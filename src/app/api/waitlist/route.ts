import { clientIp, rateLimitedShared } from "@/lib/rate-limit";
import { joinWaitlist, WaitlistUnavailable } from "@/lib/platform/waitlist";
import { isValidEmail } from "@/lib/validation";

const singleLine = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const error = (message: string, status: number) => Response.json({ ok: false, error: message }, { status });

/**
 * POST /api/waitlist: the public home page's waitlist form.
 * Body: { email, name?, company?, useCase?, plan?, source?, website? }  (`website` is a honeypot)
 * Answers the same whether or not the email was already on the list.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return error("Something went wrong. Please try again.", 400);
  // Bots fill in every field; people never see this one. Pretend it worked.
  if (typeof body.website === "string" && body.website.trim() !== "") return Response.json({ ok: true });

  // 5 sign-ups per visitor every 10 minutes (shared by every server)
  if (await rateLimitedShared(`waitlist:${clientIp(request)}`, 5, 10 * 60_000)) {
    return error("That's several sign-ups in a short time. Please wait a few minutes and try again.", 429);
  }

  const email = singleLine(body.email, 254).toLowerCase();
  if (!email || !isValidEmail(email)) return error("Please enter a valid email address.", 400);
  const useCase = typeof body.useCase === "string" ? body.useCase.trim().slice(0, 1000) : "";
  const plan = singleLine(body.plan, 40).toLowerCase();
  const source = singleLine(body.source, 60).toLowerCase().replace(/[^a-z0-9._-]+/g, "-");

  // And at most 3 per email address a day (it sends that address an email)
  if (await rateLimitedShared(`waitlist-email:${email}`, 3, 24 * 60 * 60_000)) return Response.json({ ok: true });

  try {
    await joinWaitlist({
      email,
      name: singleLine(body.name, 120),
      company: singleLine(body.company, 120),
      useCase,
      planKey: /^[a-z0-9_-]{2,40}$/.test(plan) ? plan : null,
      source,
    });
    return Response.json({ ok: true });
  } catch (e) {
    if (e instanceof WaitlistUnavailable) return error("The waitlist isn't open yet. Please use the contact form instead.", 503);
    console.error("[waitlist]", e);
    return error("Something went wrong. Please try again in a minute.", 500);
  }
}
