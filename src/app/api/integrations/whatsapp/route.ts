import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { connectWhatsApp, disconnectWhatsApp, whatsappSummary } from "@/lib/integrations/whatsapp";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * The workspace's WhatsApp Business number (owners and admins).
 * GET → what's connected and the webhook details (never the token or app secret)
 * POST { phoneNumberId, wabaId, token, appSecret } → checks them with Meta and saves them encrypted
 * DELETE → removes the connection (the message history stays)
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!canManage(ctx.workspace.role)) return { error: Response.json({ error: "Only owners and admins can manage the WhatsApp connection." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "Keys can't be stored securely on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

export async function GET() {
  const { ctx, error } = await gate();
  if (error) return error;
  return Response.json({ connection: await whatsappSummary(ctx.workspace.id) });
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const field = (key: string) => (typeof body[key] === "string" ? (body[key] as string) : "");
  if (!field("phoneNumberId").trim() || !field("wabaId").trim() || !field("token").trim() || !field("appSecret").trim()) {
    return Response.json({ error: "Fill in all four boxes first." }, { status: 400 });
  }
  try {
    return Response.json(await connectWhatsApp(ctx, { phoneNumberId: field("phoneNumberId"), wabaId: field("wabaId"), token: field("token"), appSecret: field("appSecret") }));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't connect WhatsApp." }, { status: 400 });
  }
}

export async function DELETE() {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    await disconnectWhatsApp(ctx);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't disconnect WhatsApp." }, { status: 500 });
  }
}
