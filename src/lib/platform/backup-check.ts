import "server-only";
import { GetBucketVersioningCommand, S3Client } from "@aws-sdk/client-s3";
import { decrypt } from "@/lib/integrations/crypto";
import { audit } from "@/lib/platform/account";
import type { AdminContext } from "@/lib/platform/admin";
import type { Json } from "@/types/database";
import { BACKUP_TABLES, compareCounts, judgeSupabaseBackups, restoreDrillState, supabaseProjectRef } from "./backup-check-core";
import { runSteps, summarizeSelfTest, type SelfTestResult, type SelfTestStep } from "./self-test-core";

/** What the check reaches outside the database; replaced by stand-ins in tests. */
export type BackupDeps = {
  fetcher: typeof fetch;
  /** "Enabled", "Suspended" or undefined (never turned on) for the live websites' S3 bucket. */
  bucketVersioning: (bucket: string) => Promise<string | undefined>;
  env: Record<string, string | undefined>;
  now: () => Date;
};

const realDeps = (): BackupDeps => ({
  fetcher: fetch,
  bucketVersioning: async (bucket) => (await new S3Client({ region: process.env.AWS_REGION }).send(new GetBucketVersioningCommand({ Bucket: bucket }))).Status,
  env: process.env,
  now: () => new Date(),
});

export class BackupCheckError extends Error {}

let running = false;

/** How many saved connection secrets are tried with the encryption key (enough to notice a changed key). */
const SECRET_SAMPLE = 25;

/**
 * Admin → System health → "Check backups": whether Supabase has a recent backup (or Point-in-Time
 * Recovery), whether much less data is there than at the last check, whether the encryption key still
 * opens the saved connection secrets, whether website files and the live websites' bucket keep old
 * versions, and how long since someone tested a restore. It only reads; the result is saved.
 */
export async function runBackupCheck(ctx: AdminContext, deps: BackupDeps = realDeps()) {
  if (running) throw new BackupCheckError("A backup check is already running. Wait for it to finish.");
  running = true;
  try {
    const counts: Record<string, number> = {};
    const results = await runSteps(steps(ctx, deps, counts), { timeoutMs: 60_000 });
    const summary = summarizeSelfTest(results);
    const { error } = await ctx.db.from("backup_checks").insert({
      kind: "check",
      ok: summary.ok,
      results: results as unknown as Json,
      counts: Object.keys(counts).length === BACKUP_TABLES.length ? counts : null,
      created_by: ctx.user.id,
      created_at: deps.now().toISOString(),
    });
    if (error) console.error("[backup-check] couldn't save the result:", error.message);
    await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, action: "platform.backup_check", details: { ok: summary.ok, failed: summary.failed } });
    return { results, summary, checkedAt: deps.now().toISOString() };
  } finally {
    running = false;
  }
}

function steps(ctx: AdminContext, deps: BackupDeps, counts: Record<string, number>): SelfTestStep[] {
  return [
    { name: "Database backups (Supabase)", run: () => supabaseBackups(deps) },
    {
      name: "Amount of data",
      run: async () => {
        for (const table of BACKUP_TABLES) {
          const { count, error } = await ctx.db.from(table).select("*", { count: "exact", head: true });
          if (error || typeof count !== "number") return { ok: false, detail: `Couldn't count ${table}: ${error?.message ?? "no count"}` };
          counts[table] = count;
        }
        const { data: last } = await ctx.db
          .from("backup_checks")
          .select("counts")
          .eq("kind", "check")
          .not("counts", "is", null)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        const previous = last?.counts && typeof last.counts === "object" && !Array.isArray(last.counts) ? (last.counts as Record<string, number>) : null;
        const judged = compareCounts(previous, counts);
        return { ok: judged.ok, detail: judged.detail };
      },
    },
    {
      name: "Encryption key for connections",
      run: async () => {
        const { data, error } = await ctx.db.from("integration_credentials").select("secret_enc").order("updated_at", { ascending: false }).limit(SECRET_SAMPLE);
        if (error) return { ok: false, detail: `Couldn't read the saved secrets: ${error.message}` };
        const own = deps.env.INTEGRATIONS_ENCRYPTION_KEY
          ? "INTEGRATIONS_ENCRYPTION_KEY is set: keep a copy in a password manager, apart from the backups."
          : "No INTEGRATIONS_ENCRYPTION_KEY: the key comes from SUPABASE_SECRET_KEY, so changing that key disconnects every connection. Set INTEGRATIONS_ENCRYPTION_KEY before connections are saved, or keep SUPABASE_SECRET_KEY safe.";
        if (!data?.length) return { ok: true, detail: `No connection secrets saved yet. ${own}` };
        let broken = 0;
        for (const row of data) {
          try {
            decrypt(row.secret_enc);
          } catch {
            broken += 1;
          }
        }
        if (broken) {
          return {
            ok: false,
            detail: `The encryption key can't open ${broken} of the ${data.length} newest saved connection secrets: the key was changed or a backup came from elsewhere. Put the old key back, or those connections must be connected again.`,
          };
        }
        return { ok: true, detail: `The key opens ${data.length === 1 ? "the one saved connection secret" : `all ${data.length} newest saved connection secrets`}. ${own}` };
      },
    },
    {
      name: "Website files (Supabase Storage)",
      run: async () => {
        const { error } = await ctx.db.storage.from("sites").list("", { limit: 1 });
        return error
          ? { ok: false, detail: `Couldn't read the "sites" bucket: ${error.message}` }
          : { ok: true, detail: "Every website version is kept in the \"sites\" bucket. Supabase's database backups don't include it: download it now and then for extra safety." };
      },
    },
    {
      name: "Live websites (AWS S3 versions)",
      run: async () => {
        const bucket = deps.env.SITES_S3_BUCKET;
        if (!bucket || !deps.env.AWS_REGION || !deps.env.SITES_CLOUDFRONT_DISTRIBUTION_ID || !deps.env.SITES_PUBLIC_DOMAIN) return { ok: null, detail: "Live websites on AWS aren't set up." };
        let status: string | undefined;
        try {
          status = await deps.bucketVersioning(bucket);
        } catch (error) {
          const name = error instanceof Error ? error.name : "";
          if (name === "AccessDenied" || name === "AccessDeniedException") {
            return { ok: false, detail: `The server isn't allowed to read ${bucket}'s versioning. Run terraform apply (it adds s3:GetBucketVersioning), or add it to the server's AWS role.` };
          }
          throw error;
        }
        return status === "Enabled"
          ? { ok: true, detail: `Versioning is on for ${bucket}: every overwritten or deleted file can be brought back.` }
          : { ok: false, detail: `Versioning is ${status ? status.toLowerCase() : "off"} for ${bucket}, so overwritten files are gone for good. Turn it on (terraform apply does).` };
      },
    },
    {
      name: "Restore test",
      run: async () => {
        const { data } = await ctx.db.from("backup_checks").select("created_at").eq("kind", "restore_drill").order("created_at", { ascending: false }).limit(1).maybeSingle();
        return restoreDrillState(data?.created_at ?? null, deps.now());
      },
    },
  ];
}

async function supabaseBackups(deps: BackupDeps): Promise<{ ok: boolean | null; detail: string }> {
  const ref = supabaseProjectRef(deps.env.NEXT_PUBLIC_SUPABASE_URL);
  if (!ref) return { ok: null, detail: "The database isn't on supabase.co, so Supabase's backups can't be checked from here." };
  const token = deps.env.SUPABASE_ACCESS_TOKEN;
  if (!token) return { ok: null, detail: "Not set up: add a Supabase access token as SUPABASE_ACCESS_TOKEN on the server to check the daily backups (see the deployment guide)." };
  const response = await deps.fetcher(`https://api.supabase.com/v1/projects/${ref}/database/backups`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 401 || response.status === 403) return { ok: false, detail: "Supabase refused the access token (SUPABASE_ACCESS_TOKEN): make a new one in Supabase → Account → Access Tokens." };
  if (!response.ok) return { ok: false, detail: `Supabase answered ${response.status} when asked for the backups.` };
  return judgeSupabaseBackups(await response.json().catch(() => null), deps.now());
}

/** "I tested a restore": notes that someone restored a backup into a scratch project and it worked. */
export async function recordRestoreDrill(ctx: AdminContext, note: string, now = new Date()) {
  const clean = note.trim().slice(0, 500);
  const { error } = await ctx.db.from("backup_checks").insert({ kind: "restore_drill", note: clean || null, created_by: ctx.user.id, created_at: now.toISOString() });
  if (error) throw new BackupCheckError(`Couldn't save it: ${error.message}`);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, action: "platform.restore_drill", details: { note: clean || null } });
  return { recordedAt: now.toISOString() };
}

/** The newest check (with its results) and the newest restore test, for the card when the page opens. */
export async function backupOverview(ctx: AdminContext) {
  const [check, drill] = await Promise.all([
    ctx.db.from("backup_checks").select("ok, results, created_at").eq("kind", "check").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ctx.db.from("backup_checks").select("note, created_at").eq("kind", "restore_drill").order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const results = Array.isArray(check.data?.results) ? (check.data.results as unknown as SelfTestResult[]) : [];
  return {
    lastCheck: check.data ? { ok: check.data.ok, checkedAt: check.data.created_at, results, summary: summarizeSelfTest(results) } : null,
    lastRestoreTest: drill.data ? { at: drill.data.created_at, note: drill.data.note } : null,
  };
}
