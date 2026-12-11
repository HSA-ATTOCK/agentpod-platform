import { after } from "next/server";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { notifyAdminsOfWorkspaceRequest } from "@/lib/platform/workspace-requests";
import { rateLimitedShared, tooManyRequests } from "@/lib/rate-limit";

type Result = { status: "created"; workspace_id: string } | { status: "pending"; request_id: string; new: boolean };

/** The database's reasons, in plain words. */
function friendly(message: string | undefined) {
  const m = (message ?? "").toLowerCase();
  if (m.includes("too short")) return "Give the workspace a name of at least 2 characters.";
  if (m.includes("10 workspaces")) return "You already own 10 workspaces, the most allowed.";
  if (m.includes("3 workspace requests")) return "You already have 3 workspace requests waiting for approval.";
  if (m.includes("two-step")) return "Finish two-step verification first.";
  if (m.includes("waiting for approval")) return "Your account is still waiting for approval.";
  return "Couldn't send the request. Please try again.";
}

/**
 * POST /api/workspaces/request — body: { name }
 * New workspaces need a platform administrator's approval: this files the request and tells the
 * administrators (bell + email). Platform administrators get the workspace straight away.
 */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;

  // Each request emails the administrators
  const wait = await rateLimitedShared(`workspace-request:${ctx.user.id}`, 10, 60 * 60_000);
  if (wait) return tooManyRequests(wait);

  const body = (await request.json().catch(() => ({}))) as { name?: unknown };
  const name = typeof body.name === "string" ? body.name.slice(0, 200) : "";
  // As the signed-in person: the database checks their account, two-step verification and limits
  const { data, error } = await ctx.supabase.rpc("request_workspace", { workspace_name: name });
  if (error || !data) return Response.json({ error: friendly(error?.message) }, { status: 400 });

  const result = data as unknown as Result;
  if (result.status === "created") return Response.json({ status: "created", workspaceId: result.workspace_id });
  if (result.new) after(() => notifyAdminsOfWorkspaceRequest(result.request_id).catch((e) => console.error("[workspaces/request] notify", e)));
  return Response.json({ status: "pending", alreadyWaiting: !result.new });
}
