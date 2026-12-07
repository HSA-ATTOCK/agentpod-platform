import "server-only";
import { createServerClient, parseCookieHeader } from "@supabase/ssr";
import { WORKSPACE_COOKIE } from "@/lib/data/workspace-cookie";
import { isSupabaseConfigured, supabaseEnv } from "@/lib/supabase/env";
import type { Database } from "@/types/database";
import type { ErrorReport } from "./error-details";

/**
 * Who was signed in, and in which workspace, from a request's cookies (for error reports).
 * Read-only (never refreshes or changes the session) and gives up after 2 seconds.
 */
export async function whoFromCookies(cookieHeader: string | null | undefined): Promise<Pick<ErrorReport, "user" | "workspace">> {
  if (!cookieHeader || !isSupabaseConfigured()) return {};
  const work = async () => {
    const cookies = parseCookieHeader(cookieHeader).map((c) => ({ name: c.name, value: c.value ?? "" }));
    const { url, key } = supabaseEnv();
    const supabase = createServerClient<Database>(url, key, { cookies: { getAll: () => cookies, setAll: () => {} } });
    const { data } = await supabase.auth.getClaims();
    const claims = data?.claims;
    if (!claims?.sub) return {};
    const meta = (claims.user_metadata ?? {}) as { full_name?: string; name?: string };
    const user = { id: claims.sub, email: typeof claims.email === "string" ? claims.email : undefined, name: meta.full_name ?? meta.name };
    const workspaceId = cookies.find((c) => c.name === WORKSPACE_COOKIE)?.value;
    if (!workspaceId || !/^[0-9a-f-]{36}$/i.test(decodeURIComponent(workspaceId))) return { user };
    const id = decodeURIComponent(workspaceId);
    const { data: ws } = await supabase.from("workspaces").select("name").eq("id", id).maybeSingle();
    return { user, workspace: { id, name: ws?.name } };
  };
  try {
    return await Promise.race([work(), new Promise<Pick<ErrorReport, "user" | "workspace">>((resolve) => setTimeout(() => resolve({}), 2000))]);
  } catch {
    return {};
  }
}
