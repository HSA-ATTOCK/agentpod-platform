import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { createN8nCredential, n8nCredentialForm } from "@/lib/integrations/n8n";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * App logins (n8n "credentials") typed into Baba's secure form, saved straight into the workspace's n8n.
 * Anyone who can give Baba tasks (not viewers). The values go to n8n only: Baba stores none of them and the AI never sees them.
 * GET ?type=slackApi → the fields to ask for · POST { type, name, data } → creates it in n8n and tests it there.
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (ctx.workspace.role === "viewer") return { error: Response.json({ error: "Viewers can't add app logins to n8n." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "This needs Baba's server key (SUPABASE_SECRET_KEY)." }, { status: 503 }) };
  return { ctx };
}

export async function GET(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    return Response.json(await n8nCredentialForm(ctx, new URL(request.url).searchParams.get("type") ?? ""));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't read that from n8n." }, { status: 400 });
  }
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { type?: unknown; name?: unknown; data?: unknown };
  if (typeof body.type !== "string" || !body.data || typeof body.data !== "object" || Array.isArray(body.data)) return Response.json({ error: "Fill in the form first." }, { status: 400 });
  try {
    return Response.json(await createN8nCredential(ctx, { type: body.type, name: typeof body.name === "string" ? body.name : "", data: body.data as Record<string, unknown> }));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't save it in n8n." }, { status: 400 });
  }
}
