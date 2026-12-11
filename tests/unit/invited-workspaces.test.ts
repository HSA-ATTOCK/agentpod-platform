import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The behaviour itself is tested on a real PostgreSQL: bash tests/sql/run.sh tests/sql/invited-workspaces.sql
const sql = readFileSync("supabase/migrations/20270107090000_invited_workspaces.sql", "utf8");
const pending = readFileSync("src/app/(auth)/pending/page.tsx", "utf8");

test("invited sign-ups get no personal workspace, and removed invitees get a request, not a workspace", () => {
  const trigger = sql.slice(sql.indexOf("function private.handle_new_user"), sql.indexOf("function public.ensure_workspace"));
  assert.match(trigger, /if not invited then[\s\S]*insert into public\.workspaces/);
  const ensure = sql.slice(sql.indexOf("function public.ensure_workspace"));
  assert.match(ensure, /status_reason is distinct from 'Invited to a workspace'/);
  assert.match(ensure, /insert into public\.workspace_requests/);
  assert.match(ensure, /return null;/);
  assert.match(sql, /grant execute on function public\.ensure_workspace\(\) to authenticated/);
});

test("the status screen says the workspace is waiting for approval and tells the administrators", () => {
  assert.match(pending, /from\("workspace_requests"\)/);
  assert.match(pending, /notifyAdminsOfWorkspaceRequest\(/);
  assert.match(pending, /waiting for approval/i);
});
