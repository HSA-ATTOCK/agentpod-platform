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
export const disconnectHeyReach = (org = false) => call<{ ok: true }>("DELETE", `/api/integrations/heyreach${org ? "?org=1" : ""}`);
/** HeyReach itself; the key is under Settings → Integrations → Public API (the exact page address isn't documented). */
export const HEYREACH_APP_URL = "https://app.heyreach.io";
