import "server-only";
import { inputNamesBabaHost, OWN_SITE_REFUSAL } from "@/lib/app-host";
import { canManage, type AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { credentialSource, withConnectionUse } from "./sharing";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import {
  applyDnsPlan,
  createHostingerApi,
  dnsProvider,
  HostingerError,
  planIsEmpty,
  pointDomainAtVercel,
  zoneText,
  changesPlan,
  readChanges,
  type HostingerApi,
} from "./hostinger-api";
import { apiFor as vercelApiFor, vercelConnection } from "./vercel";
import { cleanDomain, projectName } from "./vercel-api";

/**
 * Hostinger connection: the workspace pastes a Hostinger API token (hPanel → Account → API) into
 * Baba's secure box. It's encrypted in integration_credentials and only used by this server.
 * Baba can then read the DNS of the workspace's Hostinger domains and, with a person's approval
 * (or a trust for that domain for an hour or a day: lib/baba/trusted-actions),
 * point a domain at a Vercel project or make other DNS changes. Every change is checked with
 * Hostinger first and can be undone from the snapshot noted before it.
 */

export const HOSTINGER_PROVIDER = "hostinger";

export type HostingerConfig = { domains: number; connectedAt: string };

const apiBase = () => process.env.HOSTINGER_API_URL || undefined;
const apiFor = (token: string): HostingerApi => createHostingerApi(token, { baseUrl: apiBase() });

export async function hostingerConnection(workspaceId: string) {
  const db = getSupabaseAdmin();
  const { data: row } = await db
    .from("integrations")
    .select("id, config, created_at")
    .eq("workspace_id", workspaceId)
    .eq("provider", HOSTINGER_PROVIDER)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row) return null;
  const source = await credentialSource(row.id, workspaceId);
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", source.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as HostingerConfig, token: decrypt(cred.secret_enc) };
}

/** What the Integrations page shows (never the token). */
export async function hostingerSummary(workspaceId: string) {
  const conn = await withConnectionUse("read", () => hostingerConnection(workspaceId)).catch(() => null);
  return conn ? { domains: conn.config.domains ?? 0, connectedAt: conn.config.connectedAt ?? null } : null;
}

export async function connectHostinger(ctx: AppContext, rawToken: string) {
  const token = rawToken.trim().replace(/^Bearer\s+/i, "");
  if (token.length < 10 || token.length > 1000 || /\s/.test(token)) throw new Error("That doesn't look like a Hostinger API token. Copy the whole token from hPanel → Account → API.");
  // Checks the token (a wrong one is refused here, before anything is saved)
  const domains = await apiFor(token).domains();
  const config: HostingerConfig = { domains: domains.length, connectedAt: new Date().toISOString() };
  const db = getSupabaseAdmin();
  await db.from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", HOSTINGER_PROVIDER);
  const { data: row, error } = await db
    .from("integrations")
    .insert({ workspace_id: ctx.workspace.id, provider: HOSTINGER_PROVIDER, label: "Hostinger", status: "connected", connected_by: ctx.user.id, config: config as unknown as Json })
    .select("id")
    .single();
  if (error || !row) {
    if (/quota|limit/i.test(error?.message ?? "")) throw new Error("Your plan's limit on connected tools is reached. Remove one on the Integrations page, or upgrade.");
    throw new Error(`Couldn't save the Hostinger connection: ${error?.message ?? "unknown error"}`);
  }
  const { error: credError } = await db
    .from("integration_credentials")
    .upsert({ integration_id: row.id, workspace_id: ctx.workspace.id, secret_enc: encrypt(token), updated_at: new Date().toISOString() });
  if (credError) {
    await db.from("integrations").delete().eq("id", row.id);
    throw new Error(`Couldn't save the Hostinger token: ${credError.message}`);
  }
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.hostinger_connected", targetType: "integration", targetId: row.id, details: { domains: domains.length } });
  return { domains: domains.map((d) => d.domain) };
}

export async function disconnectHostinger(ctx: AppContext) {
  await getSupabaseAdmin().from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", HOSTINGER_PROVIDER);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.hostinger_disconnected" });
}

// ---- Tools Baba calls ----

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

/** Tools answered here (hostinger_connect is a card, shown by custom-tools.ts). */
export const HOSTINGER_TOOL_NAMES = new Set(["hostinger_status", "hostinger_dns_records", "hostinger_check_dns", "hostinger_point_to_vercel", "hostinger_dns_update", "hostinger_restore_dns"]);
export const HOSTINGER_NEEDS_APPROVAL = new Set(["hostinger_point_to_vercel", "hostinger_dns_update", "hostinger_restore_dns"]);
export const HOSTINGER_CARD_TOOLS = new Set(["hostinger_connect"]);

export const HOSTINGER_LABELS: Record<string, string> = {
  hostinger_connect: "Asking you to connect Hostinger",
  hostinger_status: "Checking your Hostinger domains",
  hostinger_dns_records: "Reading the domain's DNS at Hostinger",
  hostinger_check_dns: "Checking whether the DNS change has spread",
  hostinger_point_to_vercel: "Pointing your domain at Vercel (Hostinger DNS)",
  hostinger_dns_update: "Changing DNS records at Hostinger",
  hostinger_restore_dns: "Restoring the domain's earlier DNS at Hostinger",
};

export function hostingerApprovalSummary(name: string, input: Input) {
  const domain = str(input, "domain");
  if (name === "hostinger_point_to_vercel") {
    return `Point ${domain}${input.include_www === false ? "" : " (and its www / bare version)"} at the Vercel project "${str(input, "project_name")}" by changing its website records in Hostinger DNS. Email and other records stay as they are; it can be undone.`;
  }
  if (name === "hostinger_restore_dns") return `Put ${domain}'s DNS at Hostinger back to snapshot ${String(input.snapshot_id ?? "")} (undoes later changes)`;
  if (name === "hostinger_dns_update") {
    const changes = readChanges(input);
    return typeof changes === "string" ? `Change DNS records of ${domain} at Hostinger` : `Change ${domain}'s DNS at Hostinger: ${changesPlan(changes).changes.join("; ")}`;
  }
  return name;
}

const NOT_CONNECTED =
  "Hostinger isn't connected to this workspace yet. Call hostinger_connect: it shows a secure box in the chat for a Hostinger API token (made in hPanel → Account → API). Then try again.";

export async function runHostingerTool(name: string, input: Input, scope: { ctx: AppContext }): Promise<Result> {
  const { ctx } = scope;
  const conn = await hostingerConnection(ctx.workspace.id);
  if (!conn) return { text: NOT_CONNECTED, isError: true };
  const api = apiFor(conn.token);
  // Baba's own domain is never changed from a chat, and no domain is aimed at it
  if (HOSTINGER_NEEDS_APPROVAL.has(name) && inputNamesBabaHost(input)) return { text: OWN_SITE_REFUSAL, isError: true };
  try {
    switch (name) {
      case "hostinger_status":
        return { text: await statusText(api), isError: false };
      case "hostinger_dns_records":
        return await records(api, str(input, "domain"));
      case "hostinger_check_dns":
        return await checkDns(api, input);
      case "hostinger_point_to_vercel":
        return await pointToVercel(api, ctx, input);
      case "hostinger_dns_update":
        return await updateDns(api, ctx, input);
      case "hostinger_restore_dns":
        return await restoreDns(api, ctx, input);
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  } catch (error) {
    return { text: error instanceof Error ? error.message : "Something went wrong talking to Hostinger.", isError: true };
  }
}

async function statusText(api: HostingerApi) {
  const domains = await api.domains();
  if (!domains.length) return "Connected to Hostinger, but this account has no domains (or the token can't see them).";
  const lines = await Promise.all(
    domains.slice(0, 25).map(async (d) => {
      const provider = await dnsProvider(api, d.domain).catch(() => null);
      const dns = !provider ? "" : provider.atHostinger ? "DNS at Hostinger" : `DNS elsewhere (${provider.nameservers.slice(0, 2).join(", ") || "unknown"})`;
      return `- ${d.domain}${d.status ? ` (${d.status})` : ""}${d.expiresAt ? `, renews ${d.expiresAt.slice(0, 10)}` : ""}${dns ? `, ${dns}` : ""}`;
    }),
  );
  return `Connected to Hostinger. Domains:\n${lines.join("\n")}${domains.length > 25 ? `\n…and ${domains.length - 25} more.` : ""}`;
}

async function records(api: HostingerApi, raw: string): Promise<Result> {
  const domain = cleanDomain(raw);
  const [zone, snapshots, provider] = await Promise.all([api.zone(domain), api.snapshots(domain).catch(() => []), dnsProvider(api, domain).catch(() => null)]);
  return {
    text: [
      `DNS records for ${domain} at Hostinger:`,
      zoneText(zone),
      provider && !provider.atHostinger ? `Note: ${domain} doesn't use Hostinger's nameservers (${provider.nameservers.join(", ") || "unknown"}), so these records aren't the ones the world sees.` : "",
      snapshots.length ? `Saved versions (newest first, for hostinger_restore_dns): ${snapshots.slice(0, 5).map((s) => `${s.id} (${s.createdAt.slice(0, 16).replace("T", " ")}${s.reason ? `, ${s.reason}` : ""})`).join("; ")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    isError: false,
  };
}

async function checkDns(api: HostingerApi, input: Input): Promise<Result> {
  const host = cleanDomain(str(input, "host") || str(input, "domain"));
  const type = (str(input, "type") || "A").toUpperCase();
  if (!/^(A|AAAA|CNAME|MX|TXT|NS|CAA)$/.test(type)) return { text: "type must be A, AAAA, CNAME, MX, TXT, NS or CAA.", isError: true };
  const p = await api.propagation(host, type);
  return {
    text: `${type} ${host}: the domain's nameservers now serve ${p.served.length ? p.served.join(", ") : "nothing"}. ${p.locations ? `${p.propagated} of ${p.locations} test locations around the world already see it.` : ""}`.trim(),
    isError: false,
  };
}

async function pointToVercel(api: HostingerApi, ctx: AppContext, input: Input): Promise<Result> {
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can change DNS.", isError: true };
  const vercel = await vercelConnection(ctx.workspace.id);
  if (!vercel) return { text: "Vercel isn't connected. Call vercel_connect first, deploy the site, then try again.", isError: true };
  const project = projectName(str(input, "project_name"));
  const result = await pointDomainAtVercel(vercelApiFor(vercel), api, { project, domain: str(input, "domain"), includeOther: input.include_www !== false });
  if (result.changed) {
    await audit({
      actorId: ctx.user.id,
      actorEmail: ctx.user.email,
      workspaceId: ctx.workspace.id,
      action: "integration.hostinger_dns_changed",
      targetType: "domain",
      targetId: str(input, "domain"),
      details: { for: "vercel", project, snapshotBefore: result.snapshotBefore ?? null },
    });
  }
  return { text: result.text, isError: result.isError };
}

async function updateDns(api: HostingerApi, ctx: AppContext, input: Input): Promise<Result> {
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can change DNS.", isError: true };
  const domain = cleanDomain(str(input, "domain"));
  const changes = readChanges(input);
  if (typeof changes === "string") return { text: changes, isError: true };
  const provider = await dnsProvider(api, domain);
  if (!provider.atHostinger) {
    return { text: `${domain} doesn't use Hostinger's nameservers (${provider.nameservers.join(", ") || "unknown"}), so changing its DNS at Hostinger wouldn't do anything. The records go where its DNS is managed.`, isError: true };
  }
  const plan = changesPlan(changes);
  if (planIsEmpty(plan)) return { text: "Nothing to change.", isError: true };
  const { snapshotBefore } = await applyDnsPlan(api, domain, plan);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.hostinger_dns_changed", targetType: "domain", targetId: domain, details: { changes: plan.changes, snapshotBefore } });
  return {
    text: `Done. ${domain} at Hostinger:\n${plan.changes.map((c) => `- ${c}`).join("\n")}${snapshotBefore !== null ? `\n\nTo undo, restore snapshot ${snapshotBefore} (hostinger_restore_dns).` : ""}`,
    isError: false,
  };
}

async function restoreDns(api: HostingerApi, ctx: AppContext, input: Input): Promise<Result> {
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can change DNS.", isError: true };
  const domain = cleanDomain(str(input, "domain"));
  const id = Number(input.snapshot_id);
  if (!Number.isInteger(id) || id <= 0) return { text: "Give the snapshot_id (from hostinger_dns_records or the message after a change).", isError: true };
  const known = await api.snapshots(domain);
  if (!known.some((s) => s.id === id)) return { text: `There's no snapshot ${id} for ${domain}. Saved versions: ${known.slice(0, 5).map((s) => s.id).join(", ") || "none"}.`, isError: true };
  await api.restore(domain, id);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.hostinger_dns_restored", targetType: "domain", targetId: domain, details: { snapshotId: id } });
  return { text: `${domain}'s DNS at Hostinger is back to snapshot ${id}. It reaches visitors within minutes to an hour.`, isError: false };
}

export { HostingerError };
