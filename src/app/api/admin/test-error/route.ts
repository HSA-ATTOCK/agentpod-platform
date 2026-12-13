import { adminGate } from "@/lib/platform/admin";

/**
 * POST /api/admin/test-error — platform admins only. Throws a real server error on purpose, so it
 * goes the same way as any other server error and it shows up in Admin → Errors (see src/instrumentation.ts).
 * Body: { code } — a few letters that make each test a new error (repeats would be grouped).
 */
export async function POST(request: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const body = (await request.json().catch(() => ({}))) as { code?: unknown };
  const code = typeof body.code === "string" && /^[A-Z]{1,12}$/.test(body.code) ? body.code : "TEST";
  throw new Error(`Test server error ${code} (sent from Admin → System health, nothing is broken)`);
}
