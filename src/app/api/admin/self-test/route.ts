import { adminGate } from "@/lib/platform/admin";
import { runSelfTest, selfTestRunning } from "@/lib/platform/self-test";

/** The test website's browser check can wait for CloudFront (up to 90 s) and then takes about a minute. */
export const maxDuration = 300;

/**
 * POST /api/admin/self-test — platform admins only. Runs Admin → System health → "Run self-test" and
 * returns each check as passed, failed or not set up. Only one runs at a time.
 */
export async function POST() {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  if (selfTestRunning()) return Response.json({ error: "A self-test is already running. Wait for it to finish." }, { status: 409 });
  try {
    return Response.json(await runSelfTest(gate.ctx));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "The self-test stopped." }, { status: 500 });
  }
}
