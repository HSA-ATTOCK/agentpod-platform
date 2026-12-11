import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { isPushEndpoint } from "@/lib/push/endpoint";
import { pushConfigured, sendPush, vapidPublicKey } from "@/lib/push/push";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

/**
 * Phone and computer notifications for the signed-in person.
 * GET    /api/push            → { configured, publicKey }
 * POST   /api/push            body: { subscription: { endpoint, keys: { p256dh, auth } }, device } (turn on for this device)
 * POST   /api/push?test=1     sends a test notification to all your devices
 * DELETE /api/push            body: { endpoint } (turn off for this device)
 */

const KEY = /^[A-Za-z0-9_-]+=*$/;

export async function GET() {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  return Response.json({ configured: pushConfigured(), publicKey: pushConfigured() ? vapidPublicKey() : null });
}

export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  if (!pushConfigured()) return Response.json({ error: "Notifications aren't set up on the server yet." }, { status: 503 });

  if (new URL(request.url).searchParams.get("test")) {
    const result = await sendPush([ctx.user.id], {
      title: "Notifications are on",
      body: "This is how Baba will let you know when a task finishes or needs you.",
      url: "/settings",
      tag: "baba-test",
    }, { ignoreQuietHours: true });
    if (!result.devices) return Response.json({ error: "No device has notifications turned on yet." }, { status: 400 });
    return Response.json({ ok: true, ...result });
  }

  const body = (await request.json().catch(() => ({}))) as {
    subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    device?: unknown;
  };
  const endpoint = body.subscription?.endpoint;
  const p256dh = body.subscription?.keys?.p256dh;
  const auth = body.subscription?.keys?.auth;
  if (!isPushEndpoint(endpoint)) return Response.json({ error: "This browser's notification service isn't supported." }, { status: 400 });
  if (typeof p256dh !== "string" || typeof auth !== "string" || !KEY.test(p256dh) || !KEY.test(auth) || p256dh.length > 200 || auth.length > 100) {
    return Response.json({ error: "Couldn't turn on notifications. Please try again." }, { status: 400 });
  }
  const device = typeof body.device === "string" ? body.device.replace(/[^\w ·./()-]/g, "").slice(0, 100) : "";

  // One device belongs to one person: if someone else used this browser before, it moves to you.
  // One save (not delete, then add), so turning it on twice at once can't fail half-way.
  const db = getSupabaseAdmin();
  const { error } = await db.from("push_subscriptions").upsert({ user_id: ctx.user.id, endpoint, p256dh, auth, device }, { onConflict: "endpoint" });
  if (error) {
    console.error("[push] couldn't save", error.message);
    return Response.json({ error: "Couldn't turn on notifications. Please try again." }, { status: 500 });
  }
  return Response.json({ ok: true });
}

export async function DELETE(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const { endpoint } = (await request.json().catch(() => ({}))) as { endpoint?: unknown };
  if (typeof endpoint !== "string") return Response.json({ error: "Missing device." }, { status: 400 });
  // Row Level Security: only your own devices can be removed
  await ctx.supabase.from("push_subscriptions").delete().eq("endpoint", endpoint);
  return Response.json({ ok: true });
}
