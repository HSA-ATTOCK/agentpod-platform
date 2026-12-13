/**
 * The "models per agent in a chat" migration on a REAL PostgreSQL (a throwaway one started for this
 * test): it can run twice, chats keep working with the new columns, and the list of team copies is
 * server-only. Skipped when PostgreSQL's programs aren't installed (initdb, pg_ctl, psql).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MIGRATION = join(__dirname, "../../supabase/migrations/20270116090000_chat_agent_models.sql");
const versions = existsSync("/usr/lib/postgresql") ? readdirSync("/usr/lib/postgresql").sort().reverse() : [];
const BIN = versions.map((v) => `/usr/lib/postgresql/${v}/bin`).find((b) => existsSync(`${b}/initdb`));
const skip = !BIN ? "PostgreSQL isn't installed here" : false;

let dir = "";
const port = String(54000 + Math.floor(Math.random() * 900));
const asPostgres = (cmd: string, args: string[]) =>
  process.getuid?.() === 0 ? execFileSync("runuser", ["-u", "postgres", "--", cmd, ...args], { stdio: "pipe" }) : execFileSync(cmd, args, { stdio: "pipe" });
const psqlArgs = (sql: string) => ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql];
const sql = (query: string) => execFileSync(`${BIN}/psql`, psqlArgs(query), { encoding: "utf8" }).trim();
const run = () => execFileSync(`${BIN}/psql`, ["-h", dir, "-p", port, "-U", "postgres", "-d", "postgres", "-q", "-v", "ON_ERROR_STOP=1", "-f", MIGRATION], { stdio: "pipe" });
const CHAT = "33333333-3333-3333-3333-333333333333";

before(() => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "baba-pg-"));
  chmodSync(dir, 0o777);
  asPostgres(`${BIN}/initdb`, ["-D", join(dir, "data"), "-A", "trust", "-U", "postgres", "--no-sync"]);
  asPostgres(`${BIN}/pg_ctl`, ["-D", join(dir, "data"), "-o", `-k ${dir} -p ${port} -c listen_addresses='' -c fsync=off`, "-l", join(dir, "log"), "-w", "start"]);
  sql(`
    create role anon; create role authenticated;
    -- Like Supabase: Baba's server key skips row security
    create role service_role bypassrls;
    grant usage on schema public to authenticated, service_role;
    -- Like Supabase: new tables in public are open to the app's roles until a migration says otherwise
    alter default privileges in schema public grant all on tables to anon, authenticated;
    create table public.conversations (id uuid primary key, title text not null default '');
    insert into public.conversations (id) values ('${CHAT}');
  `);
  run();
});

after(() => {
  if (skip || !dir) return;
  try {
    asPostgres(`${BIN}/pg_ctl`, ["-D", join(dir, "data"), "-m", "immediate", "-w", "stop"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("can be run again, and existing chats get empty picks", { skip }, () => {
  run();
  assert.equal(sql(`select agent_models::text || '|' || coalesce(chat_model::text, 'null') || '|' || coalesce(team_key, 'null') from public.conversations`), "{}|null|null");
  sql(`update public.conversations set agent_models = '{"website-builder": {"model": "claude-opus-5-5", "effort": "high"}}', team_key = 'k'`);
  run();
  assert.match(sql(`select agent_models->'website-builder'->>'model' from public.conversations`), /claude-opus-5-5/, "running it again keeps the picks");
});

test("the list of team copies is for Baba's server only", { skip }, () => {
  assert.throws(() => sql(`set role authenticated; select * from public.agent_team_copies`), /permission denied/);
  assert.throws(() => sql(`set role anon; insert into public.agent_team_copies (key, claude_agent_id, fingerprint) values ('x', 'y', 'z')`), /permission denied/);
  sql(`set role service_role; insert into public.agent_team_copies (key, claude_agent_id, fingerprint) values ('agent:qa:claude-haiku-5-5:low', 'agent_1', 'f')`);
  assert.equal(sql(`select version from public.agent_team_copies`), "1");
  assert.equal(sql(`select relrowsecurity from pg_class where relname = 'agent_team_copies'`), "t");
});
