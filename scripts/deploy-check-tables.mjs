// Deploy workflow, once the new version answers: reads GET /api/health?tables=1 on stdin and warns
// about database migrations this version needs that haven't been run (deploys don't run them). The
// warning shows on the workflow run and in its summary. It never fails: the version is already live,
// and Admin → System health shows the same list.
//
//   curl -fsS "$APP_URL/api/health?tables=1" | node scripts/deploy-check-tables.mjs
import { appendFileSync, readFileSync } from "node:fs";

// Only names shaped like ours, so nothing in the answer can become a workflow command
const MIGRATION = /^\d{14}_[a-z0-9_]+\.sql$/;
const TABLE = /^[a-z0-9_]+$/;

let tables;
try {
  tables = JSON.parse(readFileSync(0, "utf8")).tables;
} catch {
  tables = undefined;
}

const summary = (markdown) => {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
};

const missing = Array.isArray(tables?.missing)
  ? tables.missing.filter((m) => MIGRATION.test(m?.migration ?? "") && Array.isArray(m.tables) && m.tables.length && m.tables.every((t) => TABLE.test(t)))
  : null;

if (!missing) {
  console.log("::notice title=Database tables not checked::The site didn't say which tables are missing (GET /api/health?tables=1). Check Admin → System health.");
} else if (missing.length) {
  const list = missing.map((m) => `supabase/migrations/${m.migration} (${m.tables.join(", ")})`);
  console.log(
    `::warning title=Database migrations not run::This version needs tables the database doesn't have, so the features that use them fail until you run these in the Supabase SQL editor, in this order: ${list.join("; ")}`,
  );
  summary(
    [
      "### ⚠️ Database migrations not run",
      "",
      "This version needs tables the database doesn't have. Deploys don't run migrations: run these in the Supabase SQL editor, in this order.",
      "",
      ...missing.map((m) => `1. \`supabase/migrations/${m.migration}\`: ${m.tables.map((t) => `\`${t}\``).join(", ")}`),
      "",
    ].join("\n"),
  );
} else {
  console.log("Database: every table this version needs is there.");
}

const unchecked = Number(tables?.unchecked);
if (Number.isInteger(unchecked) && unchecked > 0) {
  console.log(`::notice title=Some database tables not checked::Couldn't check ${unchecked} table${unchecked === 1 ? "" : "s"}. Admin → System health says why.`);
}
