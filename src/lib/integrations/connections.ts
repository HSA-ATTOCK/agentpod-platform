import "server-only";
import { GOOGLE_ACCESS, hasAccess, type GoogleAccess } from "./google/access";
import { fetch as undiciFetch } from "undici";
import { isBabaHost } from "@/lib/app-host";
import { publicOnlyAgent } from "@/lib/net/public-only";
import { credentialSource, sharedConnectionsText } from "./sharing";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import { listDatabases } from "./databases";
import { listOAuthAccounts, oauthAppId, PROVIDERS, type OAuthProvider } from "./oauth-apps";
import { listGoogleAccounts, workspaceGoogleAppId } from "./google/oauth";
import { likeExact } from "@/lib/utils";

/**
 * Connections that aren't OAuth sign-ins: services added with an API key from the
 * secure box in the chat (or the Integrations page). The key is encrypted and only ever
 * used by our server, and only for requests to the host it was added for.
 */

export const API_KEY_PROVIDER = "api_key";

export type ApiKeyConfig = { host: string; header: string; prefix: string; queryParam: string | null };

const HOST = /^(?=.{1,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/i;
const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|.*\.supabase\.co)$/i;

export function cleanHost(value: string) {
  const host = value.trim().replace(/^https?:\/\//i, "").split("/")[0].toLowerCase();
  if (!HOST.test(host) || PRIVATE_HOST.test(host)) return null;
  // Keys are for outside services: never for Baba's own app (that would be a back door into it)
  if (isBabaHost(host)) return null;
  return host;
}

/** api_request only reaches public addresses, checked after DNS on every connection. */
let publicOnly: ReturnType<typeof publicOnlyAgent> | null = null;

/** Saves (or replaces) an API key for a service. Returns the connection id. */
export async function saveApiKey(input: {
  workspaceId: string;
  userId: string;
  serviceName: string;
  host: string;
  header?: string;
  prefix?: string;
  queryParam?: string | null;
  key: string;
}) {
  const host = cleanHost(input.host);
  if (!host) throw new Error("That API address isn't valid. Use something like api.example.com.");
  const name = input.serviceName.trim().slice(0, 60);
  if (!name) throw new Error("Give the service a name.");
  const key = input.key.trim();
  if (key.length < 8 || key.length > 4000) throw new Error("That doesn't look like an API key.");
  const header = (input.header?.trim() || "Authorization").replace(/[^A-Za-z0-9-]/g, "");
  const config: ApiKeyConfig = {
    host,
    header,
    prefix: input.prefix ?? (header.toLowerCase() === "authorization" ? "Bearer " : ""),
    queryParam: input.queryParam?.trim().replace(/[^A-Za-z0-9_-]/g, "") || null,
  };

  const admin = getSupabaseAdmin();
  const { data: existing } = await admin
    .from("integrations")
    .select("id, config")
    .eq("workspace_id", input.workspaceId)
    .eq("provider", API_KEY_PROVIDER)
    .ilike("label", likeExact(name))
    .maybeSingle();
  // Never quietly send a key meant for one host to another: a different host needs a new name
  const existingHost = (existing?.config as { host?: string } | null)?.host;
  if (existingHost && existingHost !== host) {
    throw new Error(`"${name}" is already connected to ${existingHost}. Remove it first, or use a different name for ${host}.`);
  }
  const values = {
    workspace_id: input.workspaceId,
    provider: API_KEY_PROVIDER,
    label: name,
    status: "connected",
    connected_by: input.userId,
    config: config as unknown as Json,
  };
  const { data: row, error } = existing
    ? await admin.from("integrations").update(values).eq("id", existing.id).select("id").single()
    : await admin.from("integrations").insert(values).select("id").single();
  if (error || !row) throw new Error(`Couldn't save the key: ${error?.message ?? "unknown error"}`);
  const { error: credError } = await admin.from("integration_credentials").upsert({
    integration_id: row.id,
    workspace_id: input.workspaceId,
    secret_enc: encrypt(key),
    updated_at: new Date().toISOString(),
  });
  if (credError) throw new Error(`Couldn't save the key: ${credError.message}`);
  return row.id;
}

export async function deleteConnection(workspaceId: string, integrationId: string) {
  const { data } = await getSupabaseAdmin()
    .from("integrations")
    .delete()
    .eq("id", integrationId)
    .eq("workspace_id", workspaceId)
    .eq("provider", API_KEY_PROVIDER)
    .select("id");
  if (!data?.length) throw new Error("That connection wasn't found.");
}

async function listApiKeys(workspaceId: string) {
  const { data } = await getSupabaseAdmin()
    .from("integrations")
    .select("id, label, config, created_at")
    .eq("workspace_id", workspaceId)
    .eq("provider", API_KEY_PROVIDER)
    .order("created_at", { ascending: true });
  return (data ?? []).map((r) => ({ id: r.id, name: r.label, config: r.config as unknown as ApiKeyConfig }));
}

// ---- Tools ----

type Input = Record<string, unknown>;
const s = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

export const CONNECTION_TOOL_NAMES = new Set(["list_connections", "request_connection", "request_api_key", "api_request"]);

/** api_request changes things unless it's a GET: those wait for approval. */
/**
 * Every api_request waits for approval: many APIs change things even on GET (e.g. "send message"
 * endpoints), and we can't tell which calls are harmless for an arbitrary service.
 */
export function connectionNeedsApproval(name: string, _input: Input) {
  void _input;
  return name === "api_request";
}

export async function listConnectionsText(workspaceId: string) {
  const [google, keys, ownApp, databases] = await Promise.all([
    listGoogleAccounts(workspaceId),
    listApiKeys(workspaceId),
    workspaceGoogleAppId(workspaceId),
    listDatabases(workspaceId),
  ]);
  const lines: string[] = [];
  lines.push(
    google.length
      ? `Google accounts (Gmail, Drive, Sheets, Calendar):\n${google
          .map(
            (a) =>
              `- ${a.email}${a.isDefault ? " (default)" : ""}${a.status === "error" ? " — needs reconnecting" : ""}${
                (Object.keys(GOOGLE_ACCESS) as GoogleAccess[])
                  .filter((x) => hasAccess(a.scopes, x))
                  .map((x) => `; also ${GOOGLE_ACCESS[x].label}`)
                  .join("")
              }`,
          )
          .join("\n")}`
      : "Google: not connected yet. Use request_connection (service \"google\"): it shows a Connect button, or first a one-time setup card if this workspace hasn't added its Google app.",
  );
  lines.push(ownApp ? "This workspace has its own Google app set up." : "This workspace hasn't added its own Google app yet.");
  lines.push(
    keys.length
      ? `Services connected with an API key:\n${keys.map((k) => `- ${k.name} (host: ${k.config.host})`).join("\n")}`
      : "No services connected with an API key.",
  );
  lines.push(
    databases.length
      ? `Databases (read-only, use db_query):\n${databases.map((d) => `- ${d.name} (${d.config.engine}, database ${d.config.database})`).join("\n")}`
      : "No databases connected. Use request_database_connection to show the secure form.",
  );
  for (const p of Object.keys(PROVIDERS) as OAuthProvider[]) {
    const [accounts, app] = await Promise.all([listOAuthAccounts(workspaceId, p), oauthAppId(workspaceId, p)]);
    lines.push(
      accounts.length
        ? `${PROVIDERS[p].name}:\n${accounts.map((a) => `- ${a.label}${a.isDefault ? " (default)" : ""}${a.status === "error" ? " — needs reconnecting" : ""}`).join("\n")}`
        : `${PROVIDERS[p].name}: not connected${app ? " (app set up; use request_connection)" : " (use request_connection: it shows a one-time setup card first)"}.`,
    );
  }
  // Read straight from the table (src/lib/integrations/vercel.ts owns the connection; importing it here would pull in the app)
  const { data: vercelRow } = await getSupabaseAdmin()
    .from("integrations")
    .select("config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "vercel")
    .limit(1)
    .maybeSingle();
  const vercel = vercelRow?.config as { username?: string; teamName?: string | null } | null | undefined;
  lines.push(
    vercel
      ? `Vercel (hosting): connected as ${vercel.username}${vercel.teamName ? `, team "${vercel.teamName}"` : " (personal account)"}. Use vercel_status, vercel_deploy, vercel_add_domain and vercel_add_path (a path like example.com/shop).`
      : "Vercel (hosting): not connected. Use vercel_connect: it shows a secure box for a Vercel token.",
  );
  const { data: githubRow } = await getSupabaseAdmin()
    .from("integrations")
    .select("config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "github")
    .limit(1)
    .maybeSingle();
  lines.push(
    githubRow
      ? `GitHub (code): connected as ${(githubRow.config as { login?: string } | null)?.login ?? "?"}. Use github_status, github_repos, github_files, github_activity, github_create_repo, github_push and vercel_from_github.`
      : "GitHub (code): not connected. Use github_connect: it shows a secure box for a GitHub token.",
  );
  const { data: hostingerRow } = await getSupabaseAdmin()
    .from("integrations")
    .select("config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "hostinger")
    .limit(1)
    .maybeSingle();
  lines.push(
    hostingerRow
      ? `Hostinger (domains and DNS): connected (${(hostingerRow.config as { domains?: number } | null)?.domains ?? 0} domains). Use hostinger_status, hostinger_dns_records and hostinger_point_to_vercel.`
      : "Hostinger (domains and DNS): not connected. Use hostinger_connect: it shows a secure box for a Hostinger API token.",
  );
  const { data: cloudflareRow } = await getSupabaseAdmin()
    .from("integrations")
    .select("config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "cloudflare")
    .limit(1)
    .maybeSingle();
  lines.push(
    cloudflareRow
      ? `Cloudflare (hosting and domains): connected, account "${(cloudflareRow.config as { accountName?: string } | null)?.accountName ?? "?"}". Use cloudflare_status, cloudflare_deploy, cloudflare_add_domain and cloudflare_add_path (a path like example.com/shop).`
      : "Cloudflare (hosting and domains): not connected. Use cloudflare_connect: it shows a secure box for a Cloudflare API token.",
  );
  const { data: n8nRow } = await getSupabaseAdmin()
    .from("integrations")
    .select("config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "n8n")
    .limit(1)
    .maybeSingle();
  lines.push(
    n8nRow
      ? `n8n (automation workflows): connected at ${(n8nRow.config as { baseUrl?: string } | null)?.baseUrl ?? "?"}. Use n8n_status, n8n_nodes, n8n_read and n8n_check, and with approval n8n_save, n8n_test, n8n_publish and n8n_delete; n8n_credential_request shows a secure form for an app login. Don't use request_api_key or api_request for n8n.`
      : "n8n (automation workflows): not connected. Use n8n_connect: it shows a secure box for the n8n address and an n8n API key. Don't use request_api_key for n8n.",
  );
  const { data: heyreachRow } = await getSupabaseAdmin()
    .from("integrations")
    .select("config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "heyreach")
    .limit(1)
    .maybeSingle();
  const { data: heyreachOrgRow } = await getSupabaseAdmin()
    .from("integrations")
    .select("config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "heyreach_org")
    .limit(1)
    .maybeSingle();
  lines.push(
    heyreachRow
      ? `HeyReach (LinkedIn outreach): connected (${(heyreachRow.config as { accounts?: number } | null)?.accounts ?? 0} LinkedIn senders). Use heyreach_status, heyreach_read, and for changes heyreach_send_message, heyreach_campaign_build, heyreach_campaign_control, heyreach_leads, heyreach_manage, heyreach_senders and heyreach_voice; heyreach_linkedin_login shows a secure form to add a LinkedIn sender. Don't use request_api_key for HeyReach.`
      : "HeyReach (LinkedIn outreach): not connected. Use heyreach_connect: it shows a secure box for a HeyReach API key. Don't use request_api_key for HeyReach.",
    heyreachOrgRow
      ? `HeyReach organisation (agency key): connected (${(heyreachOrgRow.config as { workspaces?: number } | null)?.workspaces ?? 0} workspaces). Use heyreach_org_read and, for changes, heyreach_org_manage.`
      : "HeyReach organisation (agency key): not connected. Only needed to manage HeyReach workspaces, users, workspace API keys or move senders between workspaces: then use heyreach_org_connect.",
  );
  const { data: whatsappRow } = await getSupabaseAdmin()
    .from("integrations")
    .select("label, config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "whatsapp")
    .limit(1)
    .maybeSingle();
  lines.push(
    whatsappRow
      ? `WhatsApp Business: connected (${whatsappRow.label})${(whatsappRow.config as { webhookVerifiedAt?: string } | null)?.webhookVerifiedAt ? "" : ", but customers' messages only arrive once the webhook is set up in Meta (the Integrations page shows how)"}. Use whatsapp_conversations, whatsapp_read, whatsapp_templates, whatsapp_send and whatsapp_send_template.`
      : "WhatsApp Business: not connected. Use whatsapp_connect: it shows a secure box for the number's details from Meta.",
  );
  lines.push("Not built in yet (use an API key with request_api_key where the service offers one): Microsoft Teams, Notion, Salesforce, Stripe data, X (Twitter).");
  const shared = await sharedConnectionsText(workspaceId);
  if (shared) lines.push(shared);
  return lines.join("\n\n");
}

const MAX_RESPONSE = 30_000;

/** Removes the key from text, including its common encoded forms (base64, URL-encoded, JSON-escaped). */
export function hideKey(text: string, key: string) {
  const forms = new Set([
    key,
    encodeURIComponent(key),
    Buffer.from(key).toString("base64"),
    Buffer.from(key).toString("base64url"),
    Buffer.from(key).toString("base64").replace(/=+$/, ""),
    JSON.stringify(key).slice(1, -1),
  ]);
  let out = text;
  for (const form of [...forms].filter((f) => f.length >= 8).sort((a, b) => b.length - a.length)) out = out.split(form).join("[key hidden]");
  return out;
}

/** Calls a service connected with an API key. The key is added here and never returned. */
export async function apiRequest(workspaceId: string, input: Input): Promise<{ text: string; isError: boolean }> {
  const name = s(input, "service_name");
  const method = s(input, "method").toUpperCase() || "GET";
  const path = s(input, "path");
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return { text: `Method ${method} isn't allowed.`, isError: true };
  if (!path.startsWith("/") || path.startsWith("//")) return { text: "path must start with a single /", isError: true };

  const keys = await listApiKeys(workspaceId);
  const service = keys.find((k) => k.name.toLowerCase() === name.toLowerCase());
  if (!service) {
    return {
      text: `No service called "${name}" is connected. Connected: ${keys.map((k) => k.name).join(", ") || "none"}. Use request_api_key to add it.`,
      isError: true,
    };
  }
  const source = await credentialSource(service.id, workspaceId);
  const { data: cred } = await getSupabaseAdmin()
    .from("integration_credentials")
    .select("secret_enc")
    .eq("integration_id", source.id)
    .maybeSingle();
  if (!cred) return { text: `The key for ${service.name} is missing. Ask the user to add it again.`, isError: true };
  const key = decrypt(cred.secret_enc);

  const url = new URL(`https://${service.config.host}${path}`);
  if (url.host !== service.config.host) return { text: "That path points outside the service.", isError: true };
  const query = input.query && typeof input.query === "object" ? (input.query as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { Accept: "application/json" };
  if (service.config.queryParam) url.searchParams.set(service.config.queryParam, key);
  else headers[service.config.header] = `${service.config.prefix}${key}`;
  let body: string | undefined;
  if (input.body !== undefined && method !== "GET" && method !== "DELETE") {
    body = typeof input.body === "string" ? input.body : JSON.stringify(input.body);
    headers["Content-Type"] = "application/json";
  }

  try {
    // No redirects: a redirect could carry the key to another host
    if (!cleanHost(url.host)) return { text: "That service's address isn't allowed any more (private network or Baba's own app).", isError: true };
    publicOnly ??= publicOnlyAgent({ requestMs: 30_000 });
    const response = await undiciFetch(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(30_000), dispatcher: publicOnly });
    let text = await response.text();
    // Never echo the key back, even if the service does
    text = hideKey(text, key);
    if (text.length > MAX_RESPONSE) text = `${text.slice(0, MAX_RESPONSE)}\n…[cut off]`;
    const shownUrl = service.config.queryParam ? `${url.origin}${url.pathname}` : url.toString();
    return { text: `${method} ${shownUrl} → ${response.status}\n${text}`, isError: response.status >= 400 };
  } catch (error) {
    return { text: `Request failed: ${error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : error}`, isError: true };
  }
}

/** What the approval card shows for an api_request that changes something. */
export function apiRequestSummary(input: Input) {
  const body = input.body === undefined ? "" : `\n\n${(typeof input.body === "string" ? input.body : JSON.stringify(input.body, null, 2)).slice(0, 1200)}`;
  return `${s(input, "method").toUpperCase()} request to ${s(input, "service_name")}\nPath: ${s(input, "path")}${body}`;
}
