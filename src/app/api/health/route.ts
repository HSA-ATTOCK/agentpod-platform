import type { NextRequest } from "next/server";
import { missingByMigration, recentTableCheck, type TableReader } from "@/lib/platform/database-tables";
import { liveRelease } from "@/lib/platform/release";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { getSupabaseServer } from "@/lib/supabase/server";

/**
 * GET /api/health — for load balancers and uptime monitors.
 * 200 when the app and the database answer; 503 otherwise. Shows no configuration details: only the
 * running version (the commit it was built from), which the deploy workflow checks to be sure the new
 * version is the one answering (AWS quietly keeps the old one if the new one fails to start).
 *
 * GET /api/health?tables=1 also says which migrations this version needs that haven't been run
 * (deploys don't run them), as `tables: { missing: [{ migration, tables }], unchecked }`, or
 * `tables: null` when it couldn't look. The deploy workflow warns with it. It never changes the
 * status: a missing table breaks a feature, not the whole app, so the load balancer must keep it.
 * The answer is reused for a minute, so calling it often doesn't load the database.
 */
export async function GET(request: NextRequest) {
  const started = Date.now();
  let database = false;
  try {
    if (isAdminConfigured()) {
      const { error } = await getSupabaseAdmin().from("platform_settings").select("id").eq("id", 1).single();
      database = !error;
    } else {
      // Without the secret key: a cheap public call that proves the database answers
      const { error } = await (await getSupabaseServer()).auth.getClaims();
      database = !error;
    }
  } catch {
    database = false;
  }
  let tables: { missing: { migration: string; tables: string[] }[]; unchecked: number } | null | undefined;
  if (request.nextUrl.searchParams.get("tables") === "1") {
    tables = null;
    if (database && isAdminConfigured()) {
      const check = await recentTableCheck(getSupabaseAdmin() as unknown as TableReader);
      tables = { missing: missingByMigration(check.missing), unchecked: check.failed.length };
    }
  }
  return Response.json(
    { status: database ? "ok" : "degraded", database, version: liveRelease().version, ms: Date.now() - started, ...(tables === undefined ? {} : { tables }) },
    { status: database ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
