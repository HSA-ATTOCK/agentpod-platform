/**
 * Admin → System health → Backups: the parts of the backup check that don't touch the network (reading
 * Supabase's backup list, comparing how much data there is with last time, how long since a restore test).
 */

export type Judged = { ok: boolean; detail: string };

/** The tables counted each time; a big drop in any of them since the last check is a warning. */
export const BACKUP_TABLES = ["workspaces", "platform_accounts", "conversations", "tasks", "memory_entries", "sites", "integrations", "workflows"] as const;

/** Daily backups older than this mean the nightly one was missed. */
const MAX_BACKUP_HOURS = 36;
/** Test a restore at least every quarter (docs/BACKUP_AND_RECOVERY.md). */
export const RESTORE_DRILL_DAYS = 92;

const HOUR = 3_600_000;

export function ageText(ms: number) {
  const hours = Math.max(0, Math.floor(ms / HOUR));
  if (hours < 1) return "less than an hour ago";
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} days ago`;
}

/** "https://<ref>.supabase.co" → "<ref>". Anything else (a local or custom address) → null. */
export function supabaseProjectRef(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    const match = /^([a-z0-9]{10,40})\.supabase\.co$/.exec(host);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

type BackupList = { pitr_enabled?: unknown; backups?: unknown };

/** Judges the answer of Supabase's GET /v1/projects/{ref}/database/backups. */
export function judgeSupabaseBackups(body: unknown, now: Date): Judged {
  const list = (body && typeof body === "object" ? body : {}) as BackupList;
  if (list.pitr_enabled === true) return { ok: true, detail: "Point-in-Time Recovery is on: the database can be put back to any moment of the last days." };
  const finished = (Array.isArray(list.backups) ? list.backups : [])
    .filter((b): b is { status: string; inserted_at: string } => !!b && typeof b === "object" && (b as { status?: unknown }).status === "COMPLETED")
    .map((b) => Date.parse(b.inserted_at))
    .filter((t) => Number.isFinite(t) && t <= now.getTime());
  if (!finished.length) {
    return { ok: false, detail: "Supabase has no finished backup of the database. Daily backups need the Pro plan or higher (Supabase → Billing)." };
  }
  const age = now.getTime() - Math.max(...finished);
  if (age > MAX_BACKUP_HOURS * HOUR) return { ok: false, detail: `The newest finished backup is from ${ageText(age)}: the daily backup seems to have stopped. Check Supabase → Database → Backups.` };
  return { ok: true, detail: `Daily backups work: the newest finished one is from ${ageText(age)} (${finished.length} kept).` };
}

export type Drop = { table: string; before: number; after: number };

/** More than 10% and at least 5 rows fewer than at the last check, in any table, is a warning. */
export function compareCounts(previous: Record<string, number> | null, current: Record<string, number>): Judged & { drops: Drop[] } {
  const total = Object.values(current).reduce((a, b) => a + b, 0);
  if (!previous) return { ok: true, drops: [], detail: `First check: ${total} rows counted in ${Object.keys(current).length} tables, kept to compare next time.` };
  const drops: Drop[] = [];
  for (const [table, after] of Object.entries(current)) {
    const before = previous[table];
    if (typeof before !== "number") continue;
    if (before - after >= 5 && after < before * 0.9) drops.push({ table, before, after });
  }
  if (drops.length) {
    return {
      ok: false,
      drops,
      detail: `Much less data than at the last check, possibly lost: ${drops.map((d) => `${d.table}: ${d.before} → ${d.after}`).join(", ")}. If nobody deleted this on purpose, restore from a backup (docs/BACKUP_AND_RECOVERY.md).`,
    };
  }
  return { ok: true, drops, detail: `No big drop since the last check (${total} rows in ${Object.keys(current).length} tables).` };
}

/** When a person last tested restoring a backup into a scratch project. */
export function restoreDrillState(last: string | null, now: Date): Judged {
  const at = last ? Date.parse(last) : NaN;
  if (!Number.isFinite(at)) return { ok: false, detail: "A restore has never been tested. Restore a backup into a scratch Supabase project, then press \"I tested a restore\"." };
  const age = now.getTime() - at;
  const days = Math.floor(age / (24 * HOUR));
  if (days > RESTORE_DRILL_DAYS) return { ok: false, detail: `The last restore test was ${days} days ago. Test one every 3 months.` };
  return { ok: true, detail: `The last restore test was ${days < 2 ? ageText(age) : `${days} days ago`}.` };
}
