import { adminGate } from "@/lib/platform/admin";
import { adminReportSetting, sendAdminWeekly, setAdminReport } from "@/lib/platform/admin-weekly";

/** Building the report checks stuck chats with Claude, which can take a few seconds. */
export const maxDuration = 60;

/** GET /api/admin/weekly-report — platform admins only: whether you get the Monday admin report. */
export async function GET() {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  try {
    return Response.json(await adminReportSetting(gate.ctx.user.id));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Couldn't read the setting." }, { status: 500 });
  }
}

/**
 * POST /api/admin/weekly-report — body { enabled: boolean } turns your report on or off;
 * { action: "send" } emails you this week's report now (it doesn't change when the next one goes).
 */
export async function POST(request: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const body = (await request.json().catch(() => ({}))) as { enabled?: unknown; action?: unknown };
  try {
    if (body.action === "send") {
      const { sent } = await sendAdminWeekly(gate.ctx.user.id);
      return sent ? Response.json({ sent }) : Response.json({ error: "The email couldn't be sent. Check that email is set up (Self-test shows it)." }, { status: 502 });
    }
    if (typeof body.enabled !== "boolean") return Response.json({ error: "Say enabled: true or false." }, { status: 400 });
    await setAdminReport(gate.ctx.user.id, body.enabled);
    return Response.json(await adminReportSetting(gate.ctx.user.id));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Couldn't save it." }, { status: 500 });
  }
}
