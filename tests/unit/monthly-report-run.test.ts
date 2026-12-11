import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

// The monthly report check (runDueMonthlyReports) runs every 5 minutes on every server. When the
// database doesn't have the monthly_reports table yet (the migration wasn't run before a deploy), it
// threw each time and filled Admin → Errors: "Couldn't read all rows: Could not find the table
// 'public.monthly_reports' in the schema cache". The stand-in below answers as Supabase does.

let server: Server;
let monthlyReports: "missing" | "broken" = "missing";

before(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://stand-in").pathname;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (path === "/rest/v1/platform_settings") return send(200, [{ maintenance_mode: false }]);
    if (path === "/rest/v1/monthly_reports") {
      // What Supabase answered in production (PostgREST, table not in the database)
      if (monthlyReports === "missing") {
        return send(404, { code: "PGRST205", details: null, hint: "Perhaps you meant the table 'public.weekly_digests'", message: "Could not find the table 'public.monthly_reports' in the schema cache" });
      }
      return send(500, { code: "57014", details: null, hint: null, message: "canceling statement due to statement timeout" });
    }
    send(404, { message: `stand-in: ${path}` });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SUPABASE_SECRET_KEY = "monthly-run-test-key-0123456789";
});
after(() => {
  server.close();
});

/** Runs `fn`, collecting what it logs with console.warn and console.error. */
async function logged<T>(fn: () => Promise<T>) {
  const warnings: string[] = [];
  const errors: string[] = [];
  const original = { warn: console.warn, error: console.error };
  console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
  try {
    return { result: await fn(), warnings, errors };
  } finally {
    console.warn = original.warn;
    console.error = original.error;
  }
}

test("monthly report check: no monthly_reports table yet (migration not run) sends nothing, doesn't fail, and says once which migration to run", async () => {
  const { runDueMonthlyReports } = await import("../../src/lib/briefing/monthly");
  monthlyReports = "missing";
  const { result, warnings, errors } = await logged(async () => [await runDueMonthlyReports(), await runDueMonthlyReports(), await runDueMonthlyReports()]);
  assert.deepEqual(result, [{ sent: 0 }, { sent: 0 }, { sent: 0 }]);
  assert.equal(warnings.length, 1, `one warning per server, not one every 5 minutes: ${JSON.stringify(warnings)}`);
  assert.match(warnings[0], /^\[monthly report\] /);
  assert.match(warnings[0], /supabase\/migrations\/20270108090000_monthly_reports\.sql/);
  assert.deepEqual(errors, []);
});

test("monthly report check: any other database problem still fails (and is reported)", async () => {
  const { runDueMonthlyReports } = await import("../../src/lib/briefing/monthly");
  monthlyReports = "broken";
  await assert.rejects(runDueMonthlyReports(), /Couldn't read all rows: canceling statement due to statement timeout/);
});
