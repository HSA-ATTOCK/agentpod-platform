import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dueLinks, linkNotice, linksToWatch, type WatchedSite } from "../../src/lib/sites/link-watch-core";

const HOUR = 3_600_000;
const NOW = Date.parse("2027-01-13T12:00:00Z");
const site: WatchedSite = {
  id: "s1",
  name: "Bean and Brew",
  status: "live",
  current_version: 4,
  expires_at: new Date(NOW + 10 * 24 * HOUR).toISOString(),
  production_url: "https://sites.baba.test/bean",
  production_version: 3,
  custom_domain: "beanandbrew.co.uk",
  domain_status: "live",
};
const PREVIEW = "https://d123.cloudfront.net/p/abcdef0123456789ab";

test("every address visitors can reach: preview, live, own domain, and Vercel or Cloudflare", () => {
  const links = linksToWatch(site, PREVIEW, [
    { kind: "vercel", url: "https://bean.vercel.app" },
    { kind: "vercel", url: "https://bean.vercel.app/" },
    { kind: "cloudflare", url: "https://bean.acme.workers.dev" },
  ]);
  assert.deepEqual(links, [
    { kind: "preview", url: PREVIEW, version: 4 },
    { kind: "live", url: "https://sites.baba.test/bean", version: 3 },
    { kind: "domain", url: "https://beanandbrew.co.uk", version: 3 },
    { kind: "vercel", url: "https://bean.vercel.app", version: 4 },
    { kind: "cloudflare", url: "https://bean.acme.workers.dev", version: 4 },
  ]);
});

test("links nobody can open aren't checked: switched off, expired preview, domain not live yet", () => {
  assert.deepEqual(linksToWatch({ ...site, status: "disabled" }, PREVIEW, [{ kind: "vercel", url: "https://bean.vercel.app" }]), []);
  const expired = linksToWatch({ ...site, expires_at: new Date(NOW - HOUR).toISOString(), status: "preview", production_url: null, production_version: null, custom_domain: null }, PREVIEW, [], NOW);
  assert.deepEqual(expired, []);
  const pending = linksToWatch({ ...site, domain_status: "pending" }, PREVIEW, [], NOW);
  assert.equal(pending.some((l) => l.kind === "domain"), false);
  assert.equal(linksToWatch({ ...site, current_version: null }, PREVIEW, [], NOW).some((l) => l.kind === "preview"), false);
});

test("each link once a day, the longest-waiting first, a few per run", () => {
  const links = linksToWatch(site, PREVIEW, [], NOW);
  const last = new Map([
    [PREVIEW, { checked_at: new Date(NOW - 2 * HOUR).toISOString(), claimed_at: null }],
    ["https://sites.baba.test/bean", { checked_at: new Date(NOW - 30 * HOUR).toISOString(), claimed_at: null }],
  ]);
  const due = dueLinks([{ site, links }], last, NOW, 4);
  // Never checked comes first, then the oldest; the one checked 2 hours ago waits
  assert.deepEqual(due.map((d) => d.link.kind), ["domain", "live"]);
  assert.equal(dueLinks([{ site, links }], new Map(), NOW, 2).length, 2);
});

test("a link another server is checking right now is left alone, unless that check was abandoned", () => {
  const links = linksToWatch(site, PREVIEW, [], NOW).slice(0, 1);
  const claimed = new Map([[PREVIEW, { checked_at: null, claimed_at: new Date(NOW - 5 * 60_000).toISOString() }]]);
  assert.equal(dueLinks([{ site, links }], claimed, NOW, 4).length, 0);
  const abandoned = new Map([[PREVIEW, { checked_at: null, claimed_at: new Date(NOW - 20 * 60_000).toISOString() }]]);
  assert.equal(dueLinks([{ site, links }], abandoned, NOW, 4).length, 1);
});

test("the owner is told when a link breaks and when it's fixed, not every day", () => {
  const link = { kind: "domain" as const, url: "https://beanandbrew.co.uk", version: 3 };
  const brokenNow = { ok: false, broken: true, text: "NOT WORKING: ...\n- /: turned into the error screen\n- /menu: script error: x" };
  const working = { ok: true, broken: false, text: "Checked the real link: ...: no errors." };
  const small = { ok: false, broken: false, text: "Checked ... It works, but fix these before you share it:\n- /about: file didn't load" };

  const broke = linkNotice(site, link, null, brokenNow);
  assert.ok(broke);
  assert.equal(broke.kind, "broken");
  assert.match(broke.title, /Bean and Brew/);
  assert.match(broke.body, /beanandbrew\.co\.uk/);
  assert.match(broke.body, /turned into the error screen/);
  assert.match(broke.body, /Ask Baba/);
  assert.equal(linkNotice(site, link, { ok: false, broken: true }, brokenNow), null, "still broken: no repeat");
  const fixed = linkNotice(site, link, { ok: false, broken: true }, working);
  assert.ok(fixed);
  assert.equal(fixed.kind, "fixed");
  assert.equal(linkNotice(site, link, { ok: true, broken: false }, working), null);
  // Smaller problems are shown on the website's page, without a notification
  assert.equal(linkNotice(site, link, { ok: true, broken: false }, small), null);
  assert.equal(linkNotice(site, link, null, small), null);
});

test("the scheduler runs it hourly; publishing records its own check so it isn't repeated", () => {
  const root = join(__dirname, "..", "..");
  const scheduler = readFileSync(join(root, "src", "lib", "workflows", "scheduler.ts"), "utf8");
  assert.match(scheduler, /checkWebsitesDaily\(\)/);
  const sites = readFileSync(join(root, "src", "lib", "sites", "sites.ts"), "utf8");
  assert.match(sites, /recordLinkCheck\(/);
  const watch = readFileSync(join(root, "src", "lib", "sites", "link-watch.ts"), "utf8");
  assert.match(watch, /warnMissingUpdateOnce\("Daily website checks", "site_link_checks"\)/);
  assert.match(watch, /notifyInApp\(/);
  assert.match(watch, /sendEmail\(/);
});
