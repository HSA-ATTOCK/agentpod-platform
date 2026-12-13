import { getAppContext, type AppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { acceptShare, createShare, declineShare, setShareAccess, sharingView, stopShare } from "@/lib/integrations/sharing";
import { parseShareInput } from "@/lib/integrations/sharing-core";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * Sharing connections with other workspaces, by the other workspace owner's email.
 * GET   → this workspace's shares, invites for you, and connections shared with this workspace
 * POST  { integrationId, email, access: "read" | "write" } → shares a connection (owners and admins)
 * PATCH { id, action: "accept", workspaceId } | { id, action: "decline" | "stop" } | { id, action: "access", access }
 * No key or login is ever sent or returned: the other workspace's Baba uses the original through the server.
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!isAdminConfigured()) return { error: Response.json({ error: "Connections can't be shared on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

const scopeOf = (ctx: AppContext) => ({ workspaceId: ctx.workspace.id, workspaceName: ctx.workspace.name, userId: ctx.user.id, userEmail: ctx.user.email, role: ctx.workspace.role });
const failed = (e: unknown, fallback: string) => Response.json({ error: e instanceof Error ? e.message : fallback }, { status: 400 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET() {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    return Response.json(await sharingView(scopeOf(ctx)));
  } catch (e) {
    return failed(e, "Couldn't read shared connections.");
  }
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const input = parseShareInput(await request.json().catch(() => null));
  if (typeof input === "string") return Response.json({ error: input }, { status: 400 });
  try {
    return Response.json(await createShare(scopeOf(ctx), input));
  } catch (e) {
    return failed(e, "Couldn't share it.");
  }
}

export async function PATCH(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { id?: unknown; action?: unknown; workspaceId?: unknown; access?: unknown };
  const id = typeof body.id === "string" && UUID.test(body.id) ? body.id : null;
  if (!id) return Response.json({ error: "Missing share." }, { status: 400 });
  const scope = scopeOf(ctx);
  try {
    switch (body.action) {
      case "accept":
        if (typeof body.workspaceId !== "string" || !UUID.test(body.workspaceId)) return Response.json({ error: "Choose the workspace to add it to." }, { status: 400 });
        return Response.json(await acceptShare(scope, id, body.workspaceId));
      case "decline":
        await declineShare(scope, id);
        return Response.json({ ok: true });
      case "stop":
        await stopShare(scope, id);
        return Response.json({ ok: true });
      case "access":
        if (body.access !== "read" && body.access !== "write") return Response.json({ error: "Choose Read only or Read and change." }, { status: 400 });
        await setShareAccess(scope, id, body.access);
        return Response.json({ ok: true });
      default:
        return Response.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (e) {
    return failed(e, "That didn't work.");
  }
}
