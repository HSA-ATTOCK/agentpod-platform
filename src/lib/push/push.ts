import "server-only";
import webpush from "web-push";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { holdForQuietHours, parseQuietHours } from "./quiet-hours";

/**
 * Phone and computer notifications (web push). A device is added when someone turns notifications
 * on (Settings → Notifications); Baba sends to every device of the person. Works on Android, on
 * computers, and on iPhone/iPad once Baba is added to the Home Screen (iOS 16.4 or later).
 *
 * Needs VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (infrastructure/aws-setup.sh makes them).
 */

export type PushMessage = {
  title: string;
  body?: string;
  /** A page in Baba to open when the notification is tapped, e.g. "/ask?c=…". */
  url?: string;
  /** Notifications with the same tag replace each other (e.g. one per chat). */
  tag?: string;
  /** Baba is waiting for an OK: shows Approve / Decline buttons (ids only, the server checks everything again). */
  approval?: { conversationId: string; toolUseId: string; workspaceId?: string };
  /** Number shown on the app icon (things waiting for the person); without it the icon gets a dot. */
  badge?: number;
  /** Approvals: may come through during quiet hours if the person allows it. */
  urgent?: boolean;
};

export type PushOptions = {
  /** The "Send a test" button: always delivered, even during quiet hours. */
  ignoreQuietHours?: boolean;
};

export function pushConfigured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && isAdminConfigured());
}

export function vapidPublicKey() {
  return process.env.VAPID_PUBLIC_KEY ?? null;
}

let configured = false;
function setup() {
  if (configured) return;
  // The address push services can contact about problems (not shown to people)
  const contact = process.env.VAPID_SUBJECT || `mailto:${process.env.GMAIL_USER || "admin@example.com"}`;
  webpush.setVapidDetails(contact, process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
  configured = true;
}

/** Sends to every device of these people. Never throws; removes devices that have gone away. */
export async function sendPush(userIds: string[], message: PushMessage, options: PushOptions = {}): Promise<{ sent: number; devices: number; held: number }> {
  let ids = [...new Set(userIds)].filter(Boolean);
  if (!pushConfigured() || ids.length === 0) return { sent: 0, devices: 0, held: 0 };
  try {
    setup();
    const db = getSupabaseAdmin();
    // Quiet hours (Settings → Notifications), in each person's own time zone
    let held = 0;
    if (!options.ignoreQuietHours) {
      const { data: people } = await db.from("profiles").select("id, timezone, quiet_hours").in("id", ids);
      const quiet = new Set(
        (people ?? []).filter((p) => holdForQuietHours(parseQuietHours(p.quiet_hours), p.timezone || "UTC", Boolean(message.urgent))).map((p) => p.id),
      );
      held = quiet.size;
      ids = ids.filter((id) => !quiet.has(id));
      if (!ids.length) return { sent: 0, devices: 0, held };
    }
    const { data: devices, error } = await db.from("push_subscriptions").select("id, endpoint, p256dh, auth").in("user_id", ids);
    if (error || !devices?.length) return { sent: 0, devices: 0, held };
    const payload = JSON.stringify({
      title: message.title.slice(0, 120),
      body: (message.body ?? "").replace(/\s+/g, " ").trim().slice(0, 240),
      url: message.url && /^\/(?!\/)/.test(message.url) ? message.url : "/ask",
      tag: message.tag,
      approval: message.approval,
      badge: typeof message.badge === "number" && message.badge > 0 ? Math.min(Math.round(message.badge), 99) : undefined,
    });
    const gone: string[] = [];
    const delivered: string[] = [];
    await Promise.all(
      devices.map(async (d) => {
        try {
          await webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload, {
            TTL: 24 * 60 * 60,
            urgency: "high",
            timeout: 10_000,
          });
          delivered.push(d.id);
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          // 404 / 410: the device turned notifications off or the app was removed
          if (status === 404 || status === 410) gone.push(d.id);
          else console.warn("[push] couldn't send", status ?? (error instanceof Error ? error.message : error));
        }
      }),
    );
    if (gone.length) await db.from("push_subscriptions").delete().in("id", gone);
    if (delivered.length) await db.from("push_subscriptions").update({ last_sent_at: new Date().toISOString() }).in("id", delivered);
    return { sent: delivered.length, devices: devices.length, held };
  } catch (error) {
    console.warn("[push]", error instanceof Error ? error.message : error);
    return { sent: 0, devices: 0, held: 0 };
  }
}
