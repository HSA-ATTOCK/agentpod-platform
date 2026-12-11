import { maintenanceOn } from "@/lib/platform/maintenance";
import { handleWhatsAppWebhook, verifyWhatsAppWebhook } from "@/lib/integrations/whatsapp";
import { readBodyText } from "@/lib/rate-limit";

/**
 * Meta's WhatsApp webhook for one workspace's number: /api/whatsapp/webhook/<hook>.
 * GET  → Meta checks the address once (hub.verify_token must match; the challenge is sent back).
 * POST → customers' messages and delivery updates, signed with the app secret
 *        (X-Hub-Signature-256); anything unsigned or wrongly signed is refused.
 * In maintenance mode it answers 503 and Meta sends the messages again later.
 */
const MAX_BODY = 512_000;
const text = (body: string, status: number) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
const paused = () => text("Baba is down for maintenance. Please try again later.", 503);
// (GET answers with the challenge as plain text: that's what Meta expects back)

export async function GET(request: Request, { params }: { params: Promise<{ hook: string }> }) {
  const { hook } = await params;
  if (await maintenanceOn()) return paused();
  const reply = await verifyWhatsAppWebhook(hook, new URL(request.url).searchParams);
  return text(reply.body, reply.status);
}

export async function POST(request: Request, { params }: { params: Promise<{ hook: string }> }) {
  const { hook } = await params;
  // Maintenance mode: nothing is saved. Meta keeps trying for several days.
  if (await maintenanceOn()) {
    return new Response("Baba is down for maintenance. Please try again later.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Retry-After": "600", "Cache-Control": "no-store" } });
  }
  // Capped while reading (a chunked upload has no Content-Length), and decoded the way Request.text()
  // decodes: the signature is checked on exactly this text
  const raw = await readBodyText(request, MAX_BODY).catch(() => "");
  if (raw === null) return text("Body too large.", 413);
  const reply = await handleWhatsAppWebhook(hook, raw, request.headers.get("x-hub-signature-256"));
  return text(reply.body, reply.status);
}
