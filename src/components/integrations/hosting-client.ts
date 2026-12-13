"use client";

/** Browser calls for the Vercel, Hostinger and Cloudflare connections (the token goes to Baba's server only, never to the AI). */

export type VercelTeamOption = { id: string; slug: string; name: string };
export type VercelConnected = { username: string; teamId: string | null; teamName: string | null; teams: VercelTeamOption[] };

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Something went wrong. Please try again.");
  return data;
}

export const connectVercel = (token: string) => call<VercelConnected>("POST", "/api/integrations/vercel", { token });
export const chooseVercelTeam = (teamId: string | null) => call<{ teamId: string | null; teamName: string | null }>("PATCH", "/api/integrations/vercel", { teamId });
export const disconnectVercel = () => call<{ ok: true }>("DELETE", "/api/integrations/vercel");
export const saveVercelSettings = (project: string, vars: { key: string; value: string }[]) =>
  call<{ project: string; keys: string[] }>("POST", "/api/integrations/vercel/env", { project, vars });

export const VERCEL_TOKENS_URL = "https://vercel.com/account/tokens";

// ---- Hostinger (same secure-box pattern) ----
export const connectHostinger = (token: string) => call<{ domains: string[] }>("POST", "/api/integrations/hostinger", { token });
export const disconnectHostinger = () => call<{ ok: true }>("DELETE", "/api/integrations/hostinger");
export const HOSTINGER_TOKENS_URL = "https://hpanel.hostinger.com/profile/api";

// ---- GitHub (same secure-box pattern) ----
export const connectGitHub = (token: string) => call<{ login: string; orgs: string[] }>("POST", "/api/integrations/github", { token });
export const disconnectGitHub = () => call<{ ok: true }>("DELETE", "/api/integrations/github");
/** A classic token with the "repo" scope already ticked (the simplest choice). */
export const GITHUB_CLASSIC_TOKEN_URL = "https://github.com/settings/tokens/new?scopes=repo&description=Baba";
/** A fine-grained token (only the repositories chosen). */
export const GITHUB_FINE_GRAINED_URL = "https://github.com/settings/personal-access-tokens/new";

// ---- Cloudflare (same secure-box pattern) ----
export type CloudflareConnected = { accountId: string; accountName: string; accounts: { id: string; name: string }[]; subdomain: string | null };
export const connectCloudflare = (token: string, accountId?: string) => call<CloudflareConnected>("POST", "/api/integrations/cloudflare", { token, accountId: accountId?.trim() || undefined });
export const chooseCloudflareAccount = (accountId: string) => call<{ accountId: string; accountName: string; subdomain: string | null }>("PATCH", "/api/integrations/cloudflare", { accountId });
export const disconnectCloudflare = () => call<{ ok: true }>("DELETE", "/api/integrations/cloudflare");
export const CLOUDFLARE_TOKENS_URL = "https://dash.cloudflare.com/profile/api-tokens";

// ---- HeyReach (same secure-box pattern) ----
export const connectHeyReach = (key: string) => call<{ accounts: string[]; total: number }>("POST", "/api/integrations/heyreach", { key });
/** The organisation (agency) key: a separate key that manages workspaces, users and senders across workspaces. */
export const connectHeyReachOrg = (key: string) => call<{ workspaces: string[]; total: number }>("POST", "/api/integrations/heyreach", { key, org: true });
/** The secure LinkedIn login form (password, cookies, LinkedIn's code, own proxy): sent to Baba's server, then to HeyReach only. */
export const heyreachLinkedIn = (body: Record<string, unknown>) => call<{ accountId: number | null; ok?: true }>("POST", "/api/integrations/heyreach/linkedin", body);
export const heyreachLinkedInStatus = (accountId: number) =>
  call<{ status: string; failureReason: string | null; name: string | null }>("GET", `/api/integrations/heyreach/linkedin?account=${encodeURIComponent(String(accountId))}`);
export const heyreachProxyCountries = async () => (await call<{ countries: { code: string; name: string }[] }>("GET", "/api/integrations/heyreach/linkedin?countries=1")).countries;
export const disconnectHeyReach = (org = false) => call<{ ok: true }>("DELETE", `/api/integrations/heyreach${org ? "?org=1" : ""}`);
/** HeyReach itself; the key is under Settings → Integrations → Public API (the exact page address isn't documented). */
export const HEYREACH_APP_URL = "https://app.heyreach.io";

// ---- n8n (same secure-box pattern; app logins go straight to the workspace's n8n) ----
export type N8nConnected = { baseUrl: string; workflows: string[]; total: number; more: boolean };
export type N8nCredentialField = { name: string; label: string; kind: "text" | "secret" | "number" | "boolean" | "choice"; required: boolean; choices?: string[]; hint?: string };
export const connectN8n = (baseUrl: string, key: string) => call<N8nConnected>("POST", "/api/integrations/n8n", { baseUrl, key });
export const disconnectN8n = () => call<{ ok: true }>("DELETE", "/api/integrations/n8n");
export const n8nCredentialForm = (type: string) => call<{ oauth: boolean; fields: N8nCredentialField[]; credentialsUrl: string }>("GET", `/api/integrations/n8n/credentials?type=${encodeURIComponent(type)}`);
export const saveN8nCredential = (type: string, name: string, data: Record<string, unknown>) =>
  call<{ id: string; name: string; type: string; tested: boolean }>("POST", "/api/integrations/n8n/credentials", { type, name, data });
