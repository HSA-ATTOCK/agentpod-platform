"use client";

/** Browser calls for the Vercel connection (the token goes to Baba's server only, never to the AI). */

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
