import assert from "node:assert/strict";
import { test } from "node:test";
import { undoPlan, UNDO_DAYS, undoListText, type UndoRow } from "../../src/lib/baba/undo-plan";

const SITE = "5f1c7d1e-0000-4000-8000-000000000001";
const WF = "wf123";
const V = "9b2b1a40-0000-4000-8000-000000000009";

test("website changes undo to what was there before", () => {
  assert.deepEqual(undoPlan("site_restore_version", { site_id: SITE, version: 2 }, "Version 2 is now live on the preview link.", { previousVersion: 5 }), {
    tool: "site_restore_version",
    input: { site_id: SITE, version: 5 },
    label: "Put version 5 back on the preview link",
  });
  // Nothing changed, or nothing known: no undo
  assert.equal(undoPlan("site_restore_version", { site_id: SITE, version: 2 }, "", { previousVersion: 2 }), null);
  assert.equal(undoPlan("site_restore_version", { site_id: SITE, version: 2 }, "", {}), null);
  assert.deepEqual(undoPlan("site_publish_production", { site_id: SITE }, `"Ann's" version 4 is live at https://x`, { previousProductionVersion: 3 }), {
    tool: "site_publish_production",
    input: { site_id: SITE, version: 3 },
    label: "Put version 3 back on the live website",
  });
  // First time live: there's nothing to go back to
  assert.equal(undoPlan("site_publish_production", { site_id: SITE }, "live", { previousProductionVersion: null }), null);
  assert.deepEqual(undoPlan("site_schedule_update", { site_id: SITE, version: 2, run_at: "x" }, `Scheduled (id ${V}): "Ann's" version 2 goes on…`, {}), {
    tool: "site_scheduled_updates",
    input: { cancel_id: V },
    label: "Cancel the scheduled change",
  });
  assert.equal(undoPlan("site_schedule_update", { site_id: SITE }, "Something else happened.", {}), null);
});

test("memory, n8n and DNS changes", () => {
  assert.deepEqual(undoPlan("memory_delete", { id: "m1" }, "Deleted.", { memory: { category: "brand", content: "Colours: navy and gold" } }), {
    tool: "memory_save",
    input: { category: "brand", content: "Colours: navy and gold" },
    label: "Put the deleted memory back",
  });
  assert.deepEqual(undoPlan("n8n_save", { workflow_id: WF, workflow: {} }, "Updated …", { n8nVersionId: V }), {
    tool: "n8n_versions",
    input: { workflow_id: WF, action: "restore", version_id: V },
    label: "Put the workflow back as it was before",
  });
  assert.deepEqual(undoPlan("n8n_save", { workflow: {} }, `Created "Leads" (workflow_id abc42), switched off.`, {}), {
    tool: "n8n_delete",
    input: { workflow_id: "abc42" },
    label: "Delete the workflow it created (a copy is kept)",
  });
  assert.deepEqual(undoPlan("n8n_publish", { workflow_id: WF }, "switched on", {}), { tool: "n8n_publish", input: { workflow_id: WF, on: false }, label: "Switch the workflow off again" });
  assert.deepEqual(undoPlan("n8n_publish", { workflow_id: WF, on: false }, "switched off", {}), { tool: "n8n_publish", input: { workflow_id: WF, on: true }, label: "Switch the workflow back on" });
  assert.deepEqual(undoPlan("n8n_delete", { workflow_id: WF }, "deleted", { n8nVersionId: V }), {
    tool: "n8n_versions",
    input: { workflow_id: WF, action: "restore", version_id: V },
    label: "Bring the workflow back (as a new workflow, switched off)",
  });
  assert.equal(undoPlan("n8n_delete", { workflow_id: WF }, "deleted", {}), null);
  // No copy was kept (version history not set up): nothing to go back to
  assert.equal(undoPlan("n8n_save", { workflow_id: WF, workflow: {} }, "Updated …", {}), null);
  assert.deepEqual(undoPlan("hostinger_dns_update", { domain: "annsbakery.co.uk" }, "Done.\n\nTo undo, restore snapshot 812 (hostinger_restore_dns).", {}), {
    tool: "hostinger_restore_dns",
    input: { domain: "annsbakery.co.uk", snapshot_id: 812 },
    label: "Put annsbakery.co.uk's DNS records back as they were",
  });
  assert.equal(
    undoPlan("hostinger_point_to_vercel", { domain: "annsbakery.co.uk" }, "To undo, restore Hostinger DNS snapshot 9 (hostinger_restore_dns).", {})?.label,
    "Put annsbakery.co.uk's DNS records back as they were (the domain stays added on Vercel)",
  );
  assert.equal(undoPlan("hostinger_dns_update", { domain: "x.test" }, "Done.", {}), null);
});

test("paths come off again, unless something else was replaced", () => {
  assert.deepEqual(undoPlan("cloudflare_add_path", { site_name: "ann", domain: "6wix.com", path: "/bb" }, "done", {}), {
    tool: "cloudflare_remove_path",
    input: { site_name: "ann", domain: "6wix.com", path: "/bb" },
    label: "Stop showing the site at 6wix.com/bb",
  });
  assert.equal(undoPlan("cloudflare_add_path", { site_name: "ann", domain: "6wix.com/bb", replace_existing: true }, "done", {}), null);
  assert.equal(undoPlan("cloudflare_add_path", { site_name: "ann", domain: "6wix.com/bb", proxy_existing: true }, "done", {}), null);
  assert.deepEqual(undoPlan("vercel_remove_path", { project_name: "ann", domain: "6wix.com/bb" }, "done", {}), {
    tool: "vercel_add_path",
    input: { project_name: "ann", domain: "6wix.com/bb" },
    label: "Show the site at 6wix.com/bb again",
  });
});

test("things that can't be taken back get no undo", () => {
  for (const name of ["gmail_send", "outlook_send_mail", "whatsapp_send", "slack_post_message", "social_post", "vercel_deploy", "n8n_test", "workflow_checkpoint", "bookings_cancel", "site_connect_domain", "approved_action_undo"]) {
    assert.equal(undoPlan(name, { workflow_id: WF, site_id: SITE }, "Done (id 1).", { previousVersion: 1, n8nVersionId: V }), null, name);
  }
  // A failed or odd input never yields an undo
  assert.equal(undoPlan("n8n_publish", {}, "x", {}), null);
  assert.equal(undoPlan("memory_delete", { id: "m1" }, "Deleted.", { memory: null }), null);
  assert.equal(UNDO_DAYS, 7);
});

const row = (over: Partial<UndoRow>): UndoRow => ({ id: "u1", label: "Put version 5 back on the preview link", toolName: "site_restore_version", createdAt: "2027-12-20T09:00:00Z", status: "available", error: null, ...over });

test("undoListText: what can be undone, newest first", () => {
  assert.equal(
    undoListText([row({}), row({ id: "u2", status: "done", label: "Switch the workflow off again", toolName: "n8n_publish", createdAt: "2027-12-21T09:00:00Z" })]),
    [
      "Approved actions that can be undone (newest first; undo_id, what undo does, when it was done):",
      "- u1: Put version 5 back on the preview link (after site_restore_version, 20 Dec 09:00 UTC)",
      "Already undone:",
      "- u2: Switch the workflow off again (after n8n_publish, 21 Dec 09:00 UTC)",
    ].join("\n"),
  );
  assert.equal(undoListText([]), "Nothing approved in the last 7 days can be undone.");
});

test("GitHub: a push or merge puts the files back; closing and reopening swap", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(undoPlan("github_push", { repo: "annsbakery/website" }, `Pushed to annsbakery/website branch main as commit abc1234.\n(previous commit ${sha} on branch main)`, {}), {
    tool: "github_restore_commit",
    input: { repo: "annsbakery/website", branch: "main", commit_sha: sha },
    label: "Put the files on annsbakery/website (main) back as they were",
  });
  // A merged pull request: the base branch goes back (a new commit, history kept)
  assert.equal(undoPlan("github_pull_request", { repo: "a/b", action: "merge", number: 4 }, `Merged. (previous commit ${sha} on branch dev)`, {})?.input.branch, "dev");
  // Nothing changed: nothing to undo
  assert.equal(undoPlan("github_push", { repo: "a/b" }, "Nothing changed: a/b branch main already has exactly these files.", {}), null);
  assert.deepEqual(undoPlan("github_issue", { repo: "a/b", action: "close", number: 7 }, "Closed issue #7 on a/b.", {}), { tool: "github_issue", input: { repo: "a/b", action: "reopen", number: 7 }, label: "Reopen issue #7 on a/b" });
  assert.equal(undoPlan("github_pull_request", { repo: "a/b", action: "reopen", number: 3 }, "Reopened.", {})?.input.action, "close");
  // Comments, new issues and releases aren't undone this way
  assert.equal(undoPlan("github_issue", { repo: "a/b", action: "comment", number: 7, body: "hi" }, "Commented.", {}), null);
  assert.equal(undoPlan("github_issue", { repo: "a/b", action: "close", number: 7 }, "GitHub refused", {}), null);
});
