import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// Sharing a connection with another workspace on the server (src/lib/integrations/sharing.ts), against the
// stand-in database: who can share, the invite (email + bell), accepting into a workspace you own, the other
// workspace's Baba using the original's login (read only means read only), changing the access, stopping
// from either side, declining. The database rules themselves are tested on PostgreSQL in
// integration-shares-sql.test.ts. Email is a fake.

const SERVER = fileURLToPath(new URL("../fixtures/mock-supabase/server.cjs", import.meta.url));
const port = 59000 + Math.floor(Math.random() * 90);
const rest = `http://127.0.0.1:${port}/rest/v1`;
let mock: ChildProcess;

type Sharing = typeof import("../../src/lib/integrations/sharing");
type Google = typeof import("../../src/lib/integrations/google/oauth");
let sh: Sharing;
let google: Google;

const A = randomUUID(); // shares
const B = randomUUID(); // receives
const C = randomUUID(); // Bob is only an admin here
const ALICE = randomUUID();
const MIA = randomUUID(); // a member of A
const BOB = randomUUID();
const GMAIL = randomUUID();
const HUBSPOT = randomUUID();
const WHATSAPP = randomUUID();
const OTHER = randomUUID(); // a connection in B
const BOB_EMAIL = "e2e-bob@baba.test";

type Mail = { to: string; subject: string; text: string };
const mails: Mail[] = [];
const deps = {
  sendEmail: async (m: Mail) => {
    mails.push(m);
    return true;
  },
};
const alice = { workspaceId: A, workspaceName: "Acme Ltd", userId: ALICE, userEmail: "e2e-alice@baba.test", role: "owner" };
const mia = { ...alice, userId: MIA, userEmail: "e2e-mia@baba.test", role: "member" };
const bob = (workspaceId = B, role = "owner") => ({ workspaceId, workspaceName: workspaceId === B ? "Bob & Co" : "Carol's", userId: BOB, userEmail: BOB_EMAIL, role });

async function insert(table: string, row: Record<string, unknown>) {
  const response = await fetch(`${rest}/${table}`, { method: "POST", headers: { "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify([row]) });
  assert.ok(response.ok, `saving to ${table} answered ${response.status}`);
}
async function rows<T = Record<string, unknown>>(table: string, query: string) {
  return (await (await fetch(`${rest}/${table}?${query}`)).json()) as T[];
}
type Note = { user_id: string; title: string; link: string | null };
const notes = (userId: string) => rows<Note>("notifications", `user_id=eq.${userId}`);
const links = (workspaceId: string) => rows<{ id: string; shared_from: string; share_access: string; provider: string }>("integrations", `workspace_id=eq.${workspaceId}&shared_from=not.is.null`);
const audits = (action: string) => rows<{ workspace_id: string }>("audit_logs", `action=eq.${action}`);

before(async () => {
  mock = spawn(process.execPath, [SERVER], {
    env: { NODE_ENV: "test", PATH: process.env.PATH, MOCK_PORT: String(port), STORE: "1", MOCK_EXACT_FILTERS: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the stand-in didn't start")), 10_000);
    mock.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes(`on ${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    mock.on("exit", (code) => reject(new Error(`the stand-in stopped (${code})`)));
  });
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${port}`;
  process.env.SUPABASE_SECRET_KEY = "shares-test-key-0123456789";
  process.env.NEXT_PUBLIC_SITE_URL = "https://baba.example.test";
  sh = await import("../../src/lib/integrations/sharing");
  google = await import("../../src/lib/integrations/google/oauth");
  const { encrypt } = await import("../../src/lib/integrations/crypto");

  await insert("workspaces", { id: A, name: "Acme Ltd" });
  await insert("workspaces", { id: B, name: "Bob & Co" });
  await insert("workspaces", { id: C, name: "Carol's" });
  for (const [ws, user, role] of [
    [A, ALICE, "owner"],
    [A, MIA, "member"],
    [B, BOB, "owner"],
    [C, BOB, "admin"],
  ]) {
    await insert("workspace_members", { workspace_id: ws, user_id: user, role });
  }
  await insert("profiles", { id: ALICE, email: "e2e-alice@baba.test" });
  await insert("profiles", { id: BOB, email: BOB_EMAIL });
  const base = { status: "connected", is_default: true, scopes: [], shared_from: null, share_id: null, share_access: null };
  await insert("integrations", { ...base, id: GMAIL, workspace_id: A, provider: "google", label: "alice@gmail.test", account_email: "alice@gmail.test", config: { oauth_client: "workspace" } });
  await insert("integrations", { ...base, id: HUBSPOT, workspace_id: A, provider: "hubspot", label: "Acme", account_email: null, config: {} });
  await insert("integrations", { ...base, id: WHATSAPP, workspace_id: A, provider: "whatsapp", label: "+44 7700", account_email: null, config: {} });
  await insert("integrations", { ...base, id: OTHER, workspace_id: B, provider: "slack", label: "Bob's Slack", account_email: null, config: {} });
  const later = new Date(Date.now() + 3600_000).toISOString();
  await insert("integration_credentials", { integration_id: GMAIL, workspace_id: A, secret_enc: encrypt("refresh-A"), access_token_enc: encrypt("token-of-alice"), access_token_expires_at: later });
});
after(() => {
  mock?.kill();
});

let gmailShare = "";

test("owners and admins share their own connections; members, other workspaces' connections and WhatsApp can't", async () => {
  const input = { integrationId: GMAIL, email: BOB_EMAIL, access: "read" as const };
  await assert.rejects(sh.createShare(mia, input, deps), /Only owners and admins/);
  await assert.rejects(sh.createShare(alice, { ...input, integrationId: OTHER }, deps), /wasn't found in this workspace/);
  await assert.rejects(sh.createShare(alice, { ...input, integrationId: WHATSAPP }, deps), /can't be shared/);
  assert.equal(mails.length, 0);

  const { id, emailSent } = await sh.createShare(alice, input, deps);
  gmailShare = id;
  assert.equal(emailSent, true);
  const [share] = await rows<{ status: string; access: string; to_email: string; from_workspace_id: string }>("integration_shares", `id=eq.${id}`);
  assert.deepEqual([share.status, share.access, share.to_email, share.from_workspace_id], ["pending", "read", BOB_EMAIL, A]);
  assert.equal(mails[0].to, BOB_EMAIL);
  assert.match(mails[0].subject, /Acme Ltd shared Google \(alice@gmail\.test\) with you/);
  assert.match(mails[0].text, /never shown to you/);
  assert.match(mails[0].text, /https:\/\/baba\.example\.test\/integrations#shared-connections/);
  assert.equal((await notes(BOB)).length, 1, "Bob has an account, so the bell tells him too");
  assert.equal((await audits("integration.shared")).length, 1);
  await assert.rejects(sh.createShare(alice, input, deps), /already shared with e2e-bob@baba\.test/);
});

test("the invited person sees the invite and the workspaces they own (not ones they only help run)", async () => {
  const view = await sh.sharingView(bob());
  assert.deepEqual(
    view.invites.map((i) => [i.id, i.name, i.from, i.access]),
    [[gmailShare, "Google (alice@gmail.test)", "Acme Ltd", "read"]],
  );
  assert.deepEqual(view.ownedWorkspaces, [{ id: B, name: "Bob & Co" }]);
  assert.deepEqual(view.shareable.map((s) => s.name), ["Slack (Bob's Slack)"], "his own connections can be shared on, links can't");
  const aliceView = await sh.sharingView(alice);
  assert.deepEqual(aliceView.shareable.map((s) => s.name), ["Google (alice@gmail.test)", "HubSpot (Acme)"]);
  assert.deepEqual(aliceView.outgoing.map((o) => [o.email, o.status, o.workspace]), [[BOB_EMAIL, "pending", null]]);
  assert.deepEqual((await sh.sharingView(mia)).shareable, [], "members don't share");
});

test("only the invited owner accepts, into a workspace they own; the sharer is told", async () => {
  await assert.rejects(sh.acceptShare(alice, gmailShare, B), /different email/);
  await assert.rejects(sh.acceptShare(bob(C, "admin"), gmailShare, C), /Only the owner/);
  assert.equal((await links(C)).length, 0);
  await sh.acceptShare(bob(), gmailShare, B);
  const [link] = await links(B);
  assert.deepEqual([link.shared_from, link.share_access, link.provider], [GMAIL, "read", "google"]);
  assert.equal((await rows("integration_credentials", `integration_id=eq.${link.id}`)).length, 0, "no key is copied");
  assert.ok((await notes(ALICE)).some((n) => /Bob & Co accepted Google/.test(n.title)));
  const aliceView = await sh.sharingView(alice);
  assert.deepEqual(aliceView.outgoing.map((o) => [o.status, o.workspace]), [["accepted", "Bob & Co"]]);
  assert.deepEqual((await sh.sharingView(bob())).incoming.map((i) => [i.name, i.from, i.access]), [["Google (alice@gmail.test)", "Acme Ltd", "read"]]);
  assert.equal((await audits("integration.share_accepted")).length, 2, "in both workspaces' audit logs");
});

test("the other workspace's Baba uses the original's login: reading works, changes are refused when read only", async () => {
  const read = await sh.withConnectionUse("read", () => google.googleAccessToken(B));
  assert.equal(read?.token, "token-of-alice");
  assert.equal(read?.email, "alice@gmail.test");
  await assert.rejects(google.googleAccessToken(B), /shared with this workspace as read only/, "anything not marked as reading counts as a change");
  await assert.rejects(sh.withConnectionUse("write", () => google.googleAccessToken(B)), /read only/);
  // The workspace that shared it is never limited
  assert.equal((await google.googleAccessToken(A))?.token, "token-of-alice");
  assert.match(await sh.sharedConnectionsText(B), /Google \(alice@gmail\.test\), from Acme Ltd: READ ONLY/);
  assert.equal(await sh.sharedConnectionsText(A), "");
});

test("the sharer can allow changes; the other workspace can't change the access", async () => {
  await assert.rejects(sh.setShareAccess(bob(), gmailShare, "write"), /Only owners and admins of the workspace that shared it/);
  await assert.rejects(sh.setShareAccess(mia, gmailShare, "write"), /Only owners and admins/);
  await sh.setShareAccess(alice, gmailShare, "write");
  assert.equal((await links(B))[0].share_access, "write");
  assert.equal((await sh.withConnectionUse("write", () => google.googleAccessToken(B)))?.token, "token-of-alice");
  assert.match(await sh.sharedConnectionsText(B), /from Acme Ltd: read and change/);
});

test("stopping a share removes the link at once; the other side is told; strangers can't stop it", async () => {
  await assert.rejects(sh.stopShare(mia, gmailShare), /Only owners and admins/);
  await assert.rejects(sh.stopShare(bob(C, "admin"), gmailShare), /Only owners and admins of either workspace/);
  await sh.stopShare(alice, gmailShare);
  assert.equal((await links(B)).length, 0);
  assert.equal(await sh.withConnectionUse("read", () => google.googleAccessToken(B)), null, "Baba in Bob & Co can't use it any more");
  assert.ok((await notes(BOB)).some((n) => /no longer shared/.test(n.title)));
  assert.equal((await rows<{ status: string }>("integration_shares", `id=eq.${gmailShare}`))[0].status, "stopped");
  await assert.rejects(sh.stopShare(alice, gmailShare), /already ended/);
  assert.equal((await rows("integration_credentials", `integration_id=eq.${GMAIL}`)).length, 1, "the original keeps its login");
});

test("the receiving workspace can stop it too, or decline it", async () => {
  const { id } = await sh.createShare(alice, { integrationId: HUBSPOT, email: BOB_EMAIL, access: "write" }, deps);
  await sh.acceptShare(bob(), id, B);
  assert.equal((await links(B)).length, 1);
  await sh.stopShare(bob(), id);
  assert.equal((await links(B)).length, 0);
  assert.ok((await notes(ALICE)).some((n) => /no longer shared/.test(n.title)), "Alice hears it was removed");

  const again = await sh.createShare(alice, { integrationId: HUBSPOT, email: BOB_EMAIL, access: "read" }, deps);
  await assert.rejects(sh.declineShare(alice, again.id), /different email/);
  await sh.declineShare(bob(), again.id);
  assert.equal((await rows<{ status: string }>("integration_shares", `id=eq.${again.id}`))[0].status, "declined");
  assert.ok((await notes(ALICE)).some((n) => /declined HubSpot/.test(n.title)));
  await assert.rejects(sh.acceptShare(bob(), again.id, B), /no longer waiting/);
  assert.deepEqual((await sh.sharingView(bob())).invites, []);
});
