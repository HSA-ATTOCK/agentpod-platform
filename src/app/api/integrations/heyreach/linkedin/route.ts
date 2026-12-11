import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { connectLinkedIn, linkedInProxyCountries, linkedInStatus, setOwnProxy, submitLinkedInPin, type LinkedInLogin } from "@/lib/integrations/heyreach";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * Logging a LinkedIn account into the workspace's HeyReach (owners and admins), from the secure form in the chat.
 * The password, cookies, LinkedIn's code and a proxy's login go from this form to HeyReach only: they're never
 * stored by Baba, logged, or shown to the AI.
 *
 * GET ?countries=1 → HeyReach's proxy countries · GET ?account=ID → where that account's login is
 * POST { action: "login", how: "password" | "cookies", … } → starts the login, answers { accountId }
 * POST { action: "pin", accountId, pin } · POST { action: "own_proxy", accountId, proxy: { host, port, username, password } }
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!canManage(ctx.workspace.role)) return { error: Response.json({ error: "Only owners and admins can log LinkedIn accounts into HeyReach." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "HeyReach isn't available on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

const failed = (e: unknown, fallback: string) => Response.json({ error: e instanceof Error ? e.message : fallback }, { status: 400 });
const text = (v: unknown, max = 4000) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);

export async function GET(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const params = new URL(request.url).searchParams;
  try {
    if (params.get("countries") === "1") return Response.json({ countries: await linkedInProxyCountries(ctx) });
    const account = Number(params.get("account"));
    if (!Number.isInteger(account) || account <= 0) return Response.json({ error: "Which account?" }, { status: 400 });
    return Response.json(await linkedInStatus(ctx, account));
  } catch (e) {
    return failed(e, "Couldn't ask HeyReach.");
  }
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const accountId = Number(body.accountId);
  const proxyRaw = body.proxy && typeof body.proxy === "object" ? (body.proxy as Record<string, unknown>) : null;
  const proxy = proxyRaw ? { host: text(proxyRaw.host, 253) ?? "", port: Number(proxyRaw.port), username: text(proxyRaw.username, 200) ?? "", password: text(proxyRaw.password, 500) ?? "" } : undefined;
  try {
    switch (body.action) {
      case "login": {
        const login: LinkedInLogin = {
          how: body.how === "cookies" ? "cookies" : "password",
          email: text(body.email, 320),
          password: typeof body.password === "string" ? body.password.slice(0, 500) : undefined,
          twoFactorKey: text(body.twoFactorKey, 200),
          liAt: text(body.liAt),
          jsessionId: text(body.jsessionId, 500),
          userAgent: text(body.userAgent, 500),
          country: text(body.country, 2),
          proxy,
          inboxMode: text(body.inboxMode, 20),
        };
        return Response.json(await connectLinkedIn(ctx, login));
      }
      case "pin":
        if (!Number.isInteger(accountId) || accountId <= 0) return Response.json({ error: "Which account?" }, { status: 400 });
        await submitLinkedInPin(ctx, accountId, text(body.pin, 20) ?? "");
        return Response.json({ ok: true });
      case "own_proxy":
        if (!Number.isInteger(accountId) || accountId <= 0) return Response.json({ error: "Which account?" }, { status: 400 });
        if (!proxy) return Response.json({ error: "Fill in the proxy." }, { status: 400 });
        await setOwnProxy(ctx, accountId, proxy);
        return Response.json({ ok: true });
      default:
        return Response.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (e) {
    return failed(e, "Couldn't reach HeyReach.");
  }
}
