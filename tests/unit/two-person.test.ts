import assert from "node:assert/strict";
import { test } from "node:test";
import { canDecideSecond, countPeople, readTwoPersonKinds, secondPersonReason, twoPersonKind } from "../../src/lib/baba/two-person-core";

test("risky steps: going live, removing things and sending to many people", () => {
  for (const name of ["site_publish_production", "site_connect_domain", "vercel_add_domain", "vercel_add_path", "cloudflare_add_domain", "cloudflare_add_path", "cloudflare_deploy", "hostinger_point_to_vercel", "hostinger_dns_update", "hostinger_restore_dns", "vercel_from_github"]) {
    assert.equal(twoPersonKind(name, {}), "live", name);
  }
  assert.equal(twoPersonKind("vercel_deploy", {}), "live", "a Vercel deploy is live unless it says otherwise");
  assert.equal(twoPersonKind("vercel_deploy", { production: false }), null, "a test address isn't live");
  assert.equal(twoPersonKind("site_schedule_update", { target: "live" }), "live");
  assert.equal(twoPersonKind("site_schedule_update", { target: "preview" }), null);
  for (const name of ["vercel_remove_path", "cloudflare_remove_path", "n8n_delete", "business_profile_delete_reply"]) assert.equal(twoPersonKind(name, {}), "remove", name);
  for (const name of ["social_post", "business_profile_create_post"]) assert.equal(twoPersonKind(name, {}), "bulk", name);
  assert.equal(twoPersonKind("heyreach_campaign_control", { action: "start" }), "bulk");
  assert.equal(twoPersonKind("heyreach_campaign_control", { action: "resume" }), "bulk");
  assert.equal(twoPersonKind("heyreach_campaign_control", { action: "pause" }), null, "stopping is never held up");
  const leads = (n: number) => Array.from({ length: n }, (_, i) => ({ profile_url: `https://www.linkedin.com/in/p${i}` }));
  assert.equal(twoPersonKind("heyreach_leads", { action: "add_to_campaign", leads: leads(10) }), "bulk");
  assert.equal(twoPersonKind("heyreach_leads", { action: "add_to_campaign", leads: leads(9) }), null);
  assert.equal(twoPersonKind("heyreach_leads", { action: "add_to_list", leads: leads(50) }), null, "a list sends nothing");
  // Emails and invites: 10 or more people across to and cc
  const ten = Array.from({ length: 10 }, (_, i) => `p${i}@example.com`);
  assert.equal(twoPersonKind("gmail_send", { to: ten.slice(0, 6).join(", "), cc: ten.slice(6).join("; ") }), "bulk");
  assert.equal(twoPersonKind("gmail_send", { to: ten.slice(0, 9).join(",") }), null);
  assert.equal(twoPersonKind("outlook_send_mail", { to: ten }), "bulk", "lists of addresses count too");
  assert.equal(twoPersonKind("calendar_create_event", { attendees: ten.join(" ") }), "bulk");
  assert.equal(twoPersonKind("outlook_create_event", { attendees: ten.slice(0, 3).join(",") }), null);
  for (const name of ["memory_delete", "site_restore_version", "workflow_checkpoint", "slack_post_message", "whatsapp_send", "gmail_create_draft", "github_push", "bookings_cancel"]) {
    assert.equal(twoPersonKind(name, {}), null, name);
  }
});

test("counting people: addresses in text or lists, each once", () => {
  assert.equal(countPeople("a@x.com, b@x.com;c@x.com d@x.com"), 4);
  assert.equal(countPeople(["a@x.com", "A@x.com", "b@x.com"]), 2, "the same address twice is one person");
  assert.equal(countPeople("Ann <a@x.com>, Bob <b@x.com>"), 2);
  assert.equal(countPeople(undefined), 0);
  assert.equal(countPeople(42), 0);
});

test("the workspace's choice: only known kinds, each once", () => {
  assert.deepEqual(readTwoPersonKinds(["live", "bulk", "live", "nope", 3]), ["live", "bulk"]);
  assert.deepEqual(readTwoPersonKinds(null), []);
  assert.deepEqual(readTwoPersonKinds(["bulk", "remove", "live"]), ["live", "remove", "bulk"], "always the same order");
  assert.equal(secondPersonReason("live"), "Going live (live website, domain or DNS)");
  assert.equal(secondPersonReason("remove"), "Removing something");
  assert.equal(secondPersonReason("bulk"), "Sending to many people");
});

test("who can give the second OK: another owner or admin; anyone allowed to decide can decline", () => {
  const base = { requestedBy: "u1", deciderId: "u2", deciderRole: "admin" as const, allow: true };
  assert.equal(canDecideSecond(base), null);
  assert.equal(canDecideSecond({ ...base, deciderRole: "owner" }), null);
  assert.match(canDecideSecond({ ...base, deciderId: "u1" }) ?? "", /another owner or admin/, "not the person who asked");
  assert.match(canDecideSecond({ ...base, deciderRole: "member" }) ?? "", /owner or admin/);
  assert.equal(canDecideSecond({ ...base, deciderId: "u1", allow: false }), null, "the person who asked can still decline");
  assert.equal(canDecideSecond({ ...base, deciderRole: "member", allow: false }), null);
  assert.equal(canDecideSecond({ ...base, requestedBy: null }), null, "no person asked (an automatic run): any owner or admin");
  assert.match(canDecideSecond({ ...base, requestedBy: null, deciderRole: "member" }) ?? "", /owner or admin/);
});
