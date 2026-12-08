import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cloudflareHistoryView,
  cloudflareRedeployPlan,
  domainState,
  liveUrlsFor,
  mergeWebsites,
  projectTitle,
  redeployPlan,
  websiteHref,
  withCloudflare,
  withLegacyDeploys,
  type CloudflareDeployEntry,
  type DeployRow,
  type SiteBrief,
} from "../../src/lib/sites/website-model";

const row = (over: Partial<DeployRow>): DeployRow => ({
  project: "cafe",
  deploymentId: "dpl_1",
  url: "https://cafe-abc.vercel.app",
  production: true,
  status: "ready",
  source: "site",
  siteId: null,
  siteVersion: null,
  zipName: null,
  conversationId: null,
  createdBy: null,
  createdAt: "2026-12-01T10:00:00Z",
  error: null,
  ...over,
});

const site = (over: Partial<SiteBrief> = {}): SiteBrief => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "Larkspur Café",
  previewUrl: "https://preview.example/s/larkspur",
  status: "active",
  expired: false,
  currentVersion: 3,
  productionUrl: null,
  customDomain: null,
  domainStatus: null,
  conversationId: "chat-a",
  updatedAt: "2026-11-30T09:00:00Z",
  ...over,
});

test("liveUrlsFor puts own domains before .vercel.app ones and removes repeats", () => {
  assert.deepEqual(liveUrlsFor(["cafe.vercel.app", "Larkspur.example", "larkspur.example", "www.larkspur.example"]), [
    "https://larkspur.example",
    "https://www.larkspur.example",
    "https://cafe.vercel.app",
  ]);
  assert.deepEqual(liveUrlsFor([]), []);
});

test("projectTitle and websiteHref", () => {
  assert.equal(projectTitle("wmet-site"), "Wmet site");
  assert.equal(projectTitle("shop_app.v2"), "Shop app v2");
  assert.equal(websiteHref("site", "abc"), "/sites/abc");
  assert.equal(websiteHref("app", "my app"), "/sites/vercel/my%20app");
});

test("mergeWebsites attaches a Vercel project to the Baba website it was deployed from", () => {
  const s = site();
  const items = mergeWebsites({
    sites: [s],
    deploys: [row({ siteId: s.id, siteVersion: 2, conversationId: "chat-b", createdAt: "2026-12-02T10:00:00Z" })],
    legacy: [],
    projectDomains: new Map([["cafe", ["cafe.vercel.app", "larkspur.example"]]]),
  });
  assert.equal(items.length, 1);
  const [item] = items;
  assert.equal(item.kind, "site");
  assert.deepEqual(item.vercelProjects, ["cafe"]);
  assert.deepEqual(item.liveUrls, ["https://larkspur.example", "https://cafe.vercel.app"]);
  assert.deepEqual(item.conversationIds.sort(), ["chat-a", "chat-b"]);
  assert.equal(item.lastDeploy?.status, "ready");
  // The newest of the site's own change and its last deploy
  assert.equal(item.updatedAt, "2026-12-02T10:00:00Z");
});

test("mergeWebsites lists projects that aren't Baba websites as apps, newest first", () => {
  const s = site();
  const items = mergeWebsites({
    sites: [s],
    deploys: [
      row({ project: "shop-app", source: "zip", zipName: "shop.zip", createdAt: "2026-12-03T10:00:00Z", url: "https://shop-1.vercel.app" }),
      row({ project: "shop-app", source: "zip", zipName: "shop.zip", production: false, createdAt: "2026-12-02T10:00:00Z", url: "https://shop-preview.vercel.app" }),
      // A project deployed from a website that no longer exists is an app too
      row({ project: "old", siteId: "22222222-2222-4222-8222-222222222222", createdAt: "2026-11-01T10:00:00Z", url: "https://old.vercel.app" }),
    ],
    legacy: [],
  });
  assert.deepEqual(
    items.map((i) => [i.kind, i.id]),
    [
      ["app", "shop-app"],
      ["site", s.id],
      ["app", "old"],
    ],
  );
  const shop = items[0];
  assert.equal(shop.name, "Shop app");
  assert.equal(shop.href, "/sites/vercel/shop-app");
  // Without Vercel's domains: the newest live deployment's own address
  assert.deepEqual(shop.liveUrls, ["https://shop-1.vercel.app"]);
  assert.equal(shop.previewUrl, "https://shop-preview.vercel.app");
});

test("mergeWebsites adds deploys only the connection's older list remembers, without repeating known ones", () => {
  const s = site();
  const items = mergeWebsites({
    sites: [s],
    deploys: [row({ project: "cafe", siteId: s.id, url: "https://cafe-2.vercel.app", createdAt: "2026-12-02T10:00:00Z" })],
    legacy: [
      { project: "cafe", url: "https://cafe-2.vercel.app", at: "2026-12-02T10:00:00Z", siteId: s.id, production: true },
      { project: "landing", url: "https://landing.vercel.app", at: "2026-10-01T10:00:00Z", production: true },
    ],
  });
  assert.deepEqual(items.map((i) => i.id).sort(), ["landing", s.id].sort());
  const landing = items.find((i) => i.id === "landing");
  assert.equal(landing?.kind, "app");
  assert.equal(landing?.lastDeploy?.at, "2026-10-01T10:00:00Z");
});

test("withLegacyDeploys merges by deployment id or address and keeps newest first", () => {
  const rows = [row({ deploymentId: "dpl_2", url: "https://b.vercel.app", createdAt: "2026-12-02T10:00:00Z" })];
  const merged = withLegacyDeploys(
    rows,
    [
      { project: "cafe", url: "https://b.vercel.app", at: "2026-12-02T10:00:00Z", production: true, deploymentId: "dpl_2" },
      { project: "cafe", url: "https://a.vercel.app", at: "2026-11-20T10:00:00Z", production: true, deploymentId: "dpl_1" },
      { project: "other", url: "https://x.vercel.app", at: "2026-12-05T10:00:00Z", production: true },
    ],
    "cafe",
  );
  assert.deepEqual(
    merged.map((r) => r.deploymentId),
    ["dpl_2", "dpl_1"],
  );
  assert.equal(merged[1].source, "rebuild");
});

test("redeployPlan: a website's current version", () => {
  const s = { id: "site-1", name: "Larkspur", currentVersion: 4 };
  const plan = redeployPlan({ rows: [row({ siteId: "site-1", siteVersion: 3 })], currentId: "dpl_1", site: s });
  assert.equal(plan.kind, "site");
  assert.match(plan.detail, /version 3.*version 4/);
  const same = redeployPlan({ rows: [row({ siteId: "site-1", siteVersion: 4 })], currentId: "dpl_1", site: s });
  assert.match(same.detail, /current version \(4\)/);
});

test("redeployPlan: the newest zip of the same name from its chat, skipping rollbacks and previews", () => {
  const plan = redeployPlan({
    rows: [
      row({ source: "rollback", createdAt: "2026-12-04T10:00:00Z" }),
      row({ source: "zip", production: false, zipName: "preview.zip", conversationId: "chat-p", createdAt: "2026-12-03T10:00:00Z" }),
      row({ source: "zip", zipName: "shop.zip", conversationId: "chat-z", createdAt: "2026-12-02T10:00:00Z" }),
    ],
    currentId: "dpl_9",
  });
  assert.deepEqual(plan.kind === "zip" && [plan.zipName, plan.conversationId], ["shop.zip", "chat-z"]);
});

test("redeployPlan falls back to rebuilding what's live, or nothing", () => {
  assert.equal(redeployPlan({ rows: [], currentId: "dpl_7" }).kind, "rebuild");
  // A zip deploy without its chat can't be found again
  assert.equal(redeployPlan({ rows: [row({ source: "zip", zipName: "a.zip" })], currentId: "dpl_7" }).kind, "rebuild");
  assert.equal(redeployPlan({ rows: [], currentId: null }).kind, "none");
  // A site deploy whose website is gone
  assert.equal(redeployPlan({ rows: [row({ siteId: "gone" })], currentId: "dpl_7", site: null }).kind, "rebuild");
});

test("domainState in plain words", () => {
  assert.equal(domainState({ verified: false, misconfigured: false, redirect: null }).tone, "waiting");
  assert.equal(domainState({ verified: true, misconfigured: null, redirect: null }).tone, "unknown");
  assert.equal(domainState({ verified: true, misconfigured: true, redirect: null }).text, "Waiting for its DNS records");
  assert.deepEqual(domainState({ verified: true, misconfigured: false, redirect: null }), { tone: "ok", text: "Working" });
  assert.match(domainState({ verified: true, misconfigured: false, redirect: "larkspur.example" }).text, /sends visitors on to larkspur\.example/);
});

test("withCloudflare attaches a website's newest Cloudflare home, and leaves apps and other sites alone", () => {
  const s = site();
  const other = site({ id: "22222222-2222-4222-8222-222222222222", name: "Other" });
  const items = mergeWebsites({ sites: [s, other], deploys: [], legacy: [] });
  const hosting = [
    { siteId: s.id, worker: "old-name", urls: ["https://old-name.acme.workers.dev"], at: "2026-12-01T10:00:00Z", version: 1, history: [] },
    { siteId: s.id, worker: "larkspur", urls: ["https://larkspur.example", "https://larkspur.acme.workers.dev"], at: "2026-12-03T10:00:00Z", version: 3, history: [] },
  ];
  const [mine, theirs] = withCloudflare(items, hosting);
  assert.equal(mine.cloudflare?.worker, "larkspur");
  assert.deepEqual(mine.cloudflare?.urls, ["https://larkspur.example", "https://larkspur.acme.workers.dev"]);
  assert.equal(theirs.cloudflare, null);
  // An app on Vercel never gets a Cloudflare home
  const app = { ...mine, kind: "app" as const, cloudflare: undefined };
  assert.equal(withCloudflare([app], hosting)[0].cloudflare, undefined);
});

test("cloudflareRedeployPlan: nothing, the same version again, or the newest", () => {
  assert.equal(cloudflareRedeployPlan(null, 2).kind, "none");
  const again = cloudflareRedeployPlan(4, 4);
  assert.equal(again.kind, "again");
  assert.equal(again.version, 4);
  const newest = cloudflareRedeployPlan(5, 4);
  assert.equal(newest.kind, "newest");
  assert.equal(newest.version, 5);
  assert.match(newest.detail, /live site is version 4/);
  assert.equal(cloudflareRedeployPlan(1, null).detail, "Redeploy puts version 1 live.");
});

test("cloudflareHistoryView: marks what's live and offers one button per saved, working version", () => {
  const entry = (siteVersion: number | null, status: CloudflareDeployEntry["status"], at: string): CloudflareDeployEntry => ({
    at,
    by: null,
    siteVersion,
    conversationId: null,
    status,
    how: "chat",
  });
  const history = [
    entry(5, "failed", "2026-12-08T10:05:00Z"), // newest attempt failed: version 4 is still live
    entry(4, "ready", "2026-12-08T10:00:00Z"),
    entry(3, "ready", "2026-12-07T10:00:00Z"),
    entry(3, "ready", "2026-12-06T10:00:00Z"), // the same version again: only one button
    entry(2, "ready", "2026-12-05T10:00:00Z"), // no longer saved
    entry(null, "ready", "2026-12-04T10:00:00Z"),
  ];
  const view = cloudflareHistoryView(history, 4, [3, 4, 5]);
  assert.deepEqual(
    view.map((v) => [v.liveNow, v.canMakeLive, v.older]),
    [
      [false, false, false],
      [true, false, false],
      [false, true, true],
      [false, false, true],
      [false, false, true],
      [false, false, false],
    ],
  );
  // A newer saved version that worked once can be made live again (not "older")
  const forward = cloudflareHistoryView([entry(3, "ready", "2026-12-08T11:00:00Z"), entry(4, "ready", "2026-12-08T10:00:00Z")], 3, [3, 4]);
  assert.deepEqual(forward.map((v) => [v.canMakeLive, v.older]), [[false, false], [true, false]]);
});
