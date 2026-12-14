import { adminGate } from "@/lib/platform/admin";
import { BackupCheckError, backupOverview, recordRestoreDrill, runBackupCheck } from "@/lib/platform/backup-check";

export const maxDuration = 120;

/** GET /api/admin/backup-check — platform admins only: the newest backup check and restore test. */
export async function GET() {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  return Response.json(await backupOverview(gate.ctx));
}

/**
 * POST /api/admin/backup-check — platform admins only.
 *   {}                                  runs the backup check (only reads) and saves the result
 *   { "restoreTest": true, "note": "" } notes that a restore into a scratch project was tested
 */
export async function POST(request: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const body = (await request.json().catch(() => ({}))) as { restoreTest?: unknown; note?: unknown };
  try {
    if (body.restoreTest === true) return Response.json(await recordRestoreDrill(gate.ctx, typeof body.note === "string" ? body.note : ""));
    return Response.json(await runBackupCheck(gate.ctx));
  } catch (error) {
    if (error instanceof BackupCheckError) return Response.json({ error: error.message }, { status: error.message.includes("already running") ? 409 : 400 });
    return Response.json({ error: error instanceof Error ? error.message : "The backup check stopped." }, { status: 500 });
  }
}
