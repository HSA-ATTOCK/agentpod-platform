import "server-only";
import { workerName } from "@/lib/integrations/cloudflare-api";
import { cleanDomain, projectName } from "@/lib/integrations/vercel-api";
import { audit } from "@/lib/platform/account";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { AppContext } from "@/lib/data/context";
import type { Database } from "@/types/database";

/**
 * Trusted actions: steps Baba may do without asking each time
 * (supabase/migrations/20261210100000_trusted_actions.sql).
 *
 * Off by default. On an approval card for a step that can be trusted, an owner or admin can choose
 * "Approve, and allow this for an hour / a day / always". Only these kinds, each for ONE named thing:
 * - deploys of one Vercel project (vercel_deploy): an hour, a day, or until removed;
 * - deploys of one website on Cloudflare (cloudflare_deploy, by its Cloudflare site name): the same
 *   (needs supabase/migrations/20261219090000_cloudflare_trusted_deploys.sql);
 * - DNS changes for one domain at Hostinger (the three hostinger_* change tools): an hour or a day.
 * A trusted step still runs as the person who started the chat, and only if they're an owner or
 * admin (the tools check that themselves too). Creating, using and removing a trust is in the
 * workspace's change log. Settings → AI & spending lists them and removes them.
 */

export type TrustKind = Database["public"]["Tables"]["trusted_actions"]["Row"]["kind"];
export type TrustDuration = "hour" | "day" | "always";

/** What an approval card offers to trust, when the step can be trusted. */
export type TrustOffer = {
  kind: TrustKind;
  target: string;
  /** e.g. 'deploys of the Vercel project "wmet-site"' */
  label: string;
  durations: TrustDuration[];
};

export type TrustRule = {
  id: string;
  kind: TrustKind;
  target: string;
  label: string;
  createdAt: string;
  createdBy: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  useCount: number;
};

// Free-form DNS edits (hostinger_dns_update) always ask: they can point a domain anywhere
const DNS_TOOLS = new Set(["hostinger_point_to_vercel", "hostinger_restore_dns"]);
const DURATION_MS: Record<Exclude<TrustDuration, "always">, number> = { hour: 60 * 60_000, day: 24 * 60 * 60_000 };

const DEPLOY_KINDS = new Set<TrustKind>(["vercel_deploy", "cloudflare_deploy"]);

export function trustLabel(kind: TrustKind, target: string) {
  if (kind === "vercel_deploy") return `deploys of the Vercel project "${target}"`;
  if (kind === "cloudflare_deploy") return `deploys of the Cloudflare site "${target}"`;
  return `DNS changes for ${target}`;
}

/** The trust a step falls under, or null for steps that always ask. Pure, for tests. */
export function trustOffer(toolName: string, input: Record<string, unknown>): TrustOffer | null {
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
  try {
    if (toolName === "vercel_deploy") {
      // The same name the deploy itself uses
      const target = projectName(text("project_name") || text("site_name") || "baba-site");
      return target ? { kind: "vercel_deploy", target, label: trustLabel("vercel_deploy", target), durations: ["hour", "day", "always"] } : null;
    }
    if (toolName === "cloudflare_deploy") {
      // The same name the deploy itself uses
      const target = workerName(text("site_name") || "baba-site");
      return { kind: "cloudflare_deploy", target, label: trustLabel("cloudflare_deploy", target), durations: ["hour", "day", "always"] };
    }
    if (DNS_TOOLS.has(toolName)) {
      const target = cleanDomain(text("domain"));
      return { kind: "dns", target, label: trustLabel("dns", target), durations: ["hour", "day"] };
    }
  } catch {
    // A name the tool would refuse anyway: nothing to trust
  }
  return null;
}

/** When a trust made now for `duration` ends (null: until removed). Refuses "always" for DNS. */
export function trustExpiry(kind: TrustKind, duration: TrustDuration, now = Date.now()): string | null {
  if (duration === "always") {
    if (!DEPLOY_KINDS.has(kind)) throw new Error("DNS changes can be trusted for an hour or a day at most.");
    return null;
  }
  return new Date(now + DURATION_MS[duration]).toISOString();
}

function isMissingTable(error: { code?: string; message?: string } | null) {
  return Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message ?? "")));
}

/** The workspace's active trust for this step, if any. Never throws (no trust on errors). */
export async function findTrust(workspaceId: string, offer: TrustOffer): Promise<{ id: string } | null> {
  if (!isAdminConfigured()) return null;
  const { data, error } = await getSupabaseAdmin()
    .from("trusted_actions")
    .select("id, expires_at")
    .eq("workspace_id", workspaceId)
    .eq("kind", offer.kind)
    .eq("target", offer.target)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) {
    if (!isMissingTable(error)) console.error("[trusted-actions] find", error.message);
    return null;
  }
  const now = Date.now();
  const active = (data ?? []).find((row) => row.expires_at === null || Date.parse(row.expires_at) > now);
  return active ? { id: active.id } : null;
}

/** Counts a use of a trust and records it in the change log. Never throws. */
export async function recordTrustUse(ctx: AppContext, trustId: string, offer: TrustOffer, toolName: string, conversationId: string) {
  try {
    const admin = getSupabaseAdmin();
    const { data } = await admin.from("trusted_actions").select("use_count").eq("id", trustId).maybeSingle();
    await admin
      .from("trusted_actions")
      .update({ use_count: (data?.use_count ?? 0) + 1, last_used_at: new Date().toISOString() })
      .eq("id", trustId);
  } catch (error) {
    console.error("[trusted-actions] use", error instanceof Error ? error.message : error);
  }
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "trust.used",
    targetType: offer.kind,
    targetId: offer.target,
    details: { trustId, tool: toolName, conversationId },
  });
}

export type TrustResult = { ok: true; rule: TrustRule } | { ok: false; status: number; error: string };

const canManage = (ctx: AppContext) => ctx.workspace.role === "owner" || ctx.workspace.role === "admin";

/** Creates a trust (owners and admins only). An existing active one for the same thing is replaced. */
export async function createTrust(ctx: AppContext, offer: Pick<TrustOffer, "kind" | "target">, duration: TrustDuration): Promise<TrustResult> {
  if (!canManage(ctx)) return { ok: false, status: 403, error: "Only owners and admins can let Baba do steps without asking." };
  if (!isAdminConfigured()) return { ok: false, status: 501, error: "Trusted actions need SUPABASE_SECRET_KEY on the server." };
  let expiresAt: string | null;
  try {
    expiresAt = trustExpiry(offer.kind, duration);
  } catch (error) {
    return { ok: false, status: 400, error: error instanceof Error ? error.message : "Invalid duration." };
  }
  const admin = getSupabaseAdmin();
  const now = new Date().toISOString();
  // One rule per thing: the new choice replaces an older one
  const { error: revokeError } = await admin
    .from("trusted_actions")
    .update({ revoked_at: now, revoked_by: ctx.user.id })
    .eq("workspace_id", ctx.workspace.id)
    .eq("kind", offer.kind)
    .eq("target", offer.target)
    .is("revoked_at", null);
  if (isMissingTable(revokeError)) {
    return { ok: false, status: 501, error: "Trusted actions aren't set up yet (run supabase/migrations/20261210100000_trusted_actions.sql)." };
  }
  const { data, error } = await admin
    .from("trusted_actions")
    .insert({ workspace_id: ctx.workspace.id, kind: offer.kind, target: offer.target, created_by: ctx.user.id, expires_at: expiresAt })
    .select("*")
    .single();
  if (error || !data) {
    console.error("[trusted-actions] create", error?.message);
    // The database doesn't know this kind yet: the migration that adds it hasn't been run
    if (offer.kind === "cloudflare_deploy" && error?.code === "23514") {
      return { ok: false, status: 501, error: "Trusting Cloudflare deploys isn't set up yet (run supabase/migrations/20261219090000_cloudflare_trusted_deploys.sql). The step was still approved." };
    }
    return { ok: false, status: 500, error: "Couldn't save that. Please try again." };
  }
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "trust.created",
    targetType: offer.kind,
    targetId: offer.target,
    details: { trustId: data.id, duration, expiresAt },
  });
  return { ok: true, rule: toRule(data) };
}

/** Removes a trust (owners and admins only). */
export async function revokeTrust(ctx: AppContext, trustId: string): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!canManage(ctx)) return { ok: false, status: 403, error: "Only owners and admins can change trusted actions." };
  if (!isAdminConfigured()) return { ok: false, status: 501, error: "Trusted actions need SUPABASE_SECRET_KEY on the server." };
  const { data, error } = await getSupabaseAdmin()
    .from("trusted_actions")
    .update({ revoked_at: new Date().toISOString(), revoked_by: ctx.user.id })
    .eq("id", trustId)
    .eq("workspace_id", ctx.workspace.id)
    .is("revoked_at", null)
    .select("kind, target")
    .maybeSingle();
  if (error) {
    console.error("[trusted-actions] revoke", error.message);
    return { ok: false, status: 500, error: "Couldn't remove it. Please try again." };
  }
  if (!data) return { ok: false, status: 404, error: "That trusted action was already removed." };
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "trust.removed",
    targetType: data.kind,
    targetId: data.target,
    details: { trustId },
  });
  return { ok: true };
}

/** The workspace's active trusts, newest first (read as the person, through Row Level Security). */
export async function listTrusts(ctx: AppContext): Promise<{ available: boolean; rules: TrustRule[] }> {
  const { data, error } = await ctx.supabase
    .from("trusted_actions")
    .select("*")
    .eq("workspace_id", ctx.workspace.id)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    if (!isMissingTable(error)) console.error("[trusted-actions] list", error.message);
    return { available: false, rules: [] };
  }
  const now = Date.now();
  return { available: true, rules: (data ?? []).filter((row) => row.expires_at === null || Date.parse(row.expires_at) > now).map(toRule) };
}

function toRule(row: Database["public"]["Tables"]["trusted_actions"]["Row"]): TrustRule {
  return {
    id: row.id,
    kind: row.kind,
    target: row.target,
    label: trustLabel(row.kind, row.target),
    createdAt: row.created_at,
    createdBy: row.created_by,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    useCount: row.use_count,
  };
}
