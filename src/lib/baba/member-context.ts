import "server-only";
import type { AppContext } from "@/lib/data/context";
import { platformLimits, stricter } from "@/lib/platform/limits";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";

/**
 * Acts as one member of a workspace without their browser: for work Baba's server does in the
 * background (following a task after the app was closed). Uses the secret-key client, which the
 * callers always scope to this workspace, like scheduled workflow runs do.
 *
 * Null when the person is no longer an approved member who can run tasks (or there's no secret key).
 * A browser sign-in can't be used for this: it expires after an hour, and tasks can run for many.
 */
export async function memberContext(workspaceId: string, userId: string | null | undefined): Promise<AppContext | null> {
  if (!userId || !isAdminConfigured()) return null;
  const admin = getSupabaseAdmin();
  const [{ data: ws }, { data: member }, { data: account }, { data: profile }] = await Promise.all([
    admin.from("workspaces").select("id, name, slug, task_cap_usd, monthly_limit_usd, logo_url").eq("id", workspaceId).maybeSingle(),
    admin.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle(),
    admin.from("platform_accounts").select("status").eq("user_id", userId).maybeSingle(),
    admin.from("profiles").select("id, email, full_name").eq("id", userId).maybeSingle(),
  ]);
  if (!ws || !member || !profile || account?.status !== "approved") return null;
  const limits = await platformLimits(admin, ws.id);
  return {
    supabase: admin as unknown as AppContext["supabase"],
    user: { id: profile.id, fullName: profile.full_name || profile.email, email: profile.email },
    workspace: {
      id: ws.id,
      name: ws.name,
      slug: ws.slug,
      role: member.role as AppContext["workspace"]["role"],
      taskCapUsd: stricter(Number(ws.task_cap_usd), limits.taskCapUsd),
      monthlyLimitUsd: stricter(Number(ws.monthly_limit_usd), limits.monthlyLimitUsd),
      logoUrl: ws.logo_url,
      dailyLimitUsd: limits.dailyLimitUsd,
      limits,
    },
    workspaces: [],
    isPlatformAdmin: false,
  };
}
