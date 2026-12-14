import assert from "node:assert/strict";
import { test } from "node:test";
import { auditSite, compareIssues, listSearchSites, searchWeek, seoWatchSummary } from "../../src/lib/seo/seo-watch-core";

const GOOD = (title: string) =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="viewport" content="width=device-width"><meta name="description" content="Fresh sourdough and cakes in Leeds, baked every morning."></head><body><h1>${title}</h1><img src="a.png" alt="Bread"></body></html>`;

test("a tidy website has no problems", () => {
  const pages = [{ path: "index.html", html: GOOD("Sunny Bakery") }, { path: "about.html", html: GOOD("About Sunny Bakery") }];
  assert.deepEqual(auditSite(pages, ["index.html", "about.html", "sitemap.xml", "robots.txt"], "User-agent: *\nAllow: /"), []);
  // Blocking one folder is fine; only blocking everything is a problem
  assert.deepEqual(auditSite(pages, ["index.html", "about.html", "sitemap.xml"], "User-agent: *\nDisallow: /private/"), []);
});

test("auditSite finds the common problems, each once, with a plain message", () => {
  const pages = [
    { path: "index.html", html: `<html><head><title>${"Sunny Bakery — the best sourdough, cakes and pastries in the whole of Leeds"}</title><meta name="robots" content="noindex"></head><body><h1>A</h1><h1>B</h1><img src="a.png"><img src="b.png" alt=""><img src="c.png"></body></html>` },
    { path: "about.html", html: "<html lang='en'><head><meta name='viewport' content='width=device-width'></head><body><p>About</p></body></html>" },
    { path: "menu.html", html: GOOD("Menu") },
    { path: "menu2.html", html: GOOD("Menu") },
    { path: "fr/index.html", html: "<html><body>no title</body></html>" },
  ];
  const issues = auditSite(pages, pages.map((p) => p.path), "User-agent: *\nDisallow: /");
  const keys = issues.map((i) => i.key).sort();
  assert.deepEqual(keys, [
    "alt:index.html",
    "description:about.html",
    "description:index.html",
    "duplicate-title:menu2.html",
    "h1:about.html",
    "lang:index.html",
    "long-title:index.html",
    "many-h1:index.html",
    "no-sitemap:site",
    "noindex:index.html",
    "robots-blocks:site",
    "title:about.html",
    "viewport:index.html",
  ]);
  const byKey = new Map(issues.map((i) => [i.key, i]));
  assert.equal(byKey.get("noindex:index.html")!.severity, "fix");
  assert.equal(byKey.get("robots-blocks:site")!.severity, "fix");
  assert.equal(byKey.get("description:index.html")!.severity, "improve");
  assert.match(byKey.get("alt:index.html")!.message, /2 pictures have no description/);
  assert.match(byKey.get("long-title:index.html")!.message, /\d+ characters/);
  assert.match(byKey.get("duplicate-title:menu2.html")!.message, /same title as menu\.html/);
  // Problems that stop Google come first
  assert.equal(issues[0].severity, "fix");
});

test("compareIssues says what's new and how many were fixed (nothing is 'new' the first time)", () => {
  const now = [
    { key: "a:x", page: "x", message: "A", severity: "improve" as const },
    { key: "b:y", page: "y", message: "B", severity: "fix" as const },
  ];
  assert.deepEqual(compareIssues(null, now), { added: [], fixed: 0 });
  const c = compareIssues(["a:x", "c:z", "d:z"], now);
  assert.deepEqual(c.added.map((i) => i.key), ["b:y"]);
  assert.equal(c.fixed, 2);
});

type Call = { url: string; body: Record<string, unknown> | null };
function fakeGoogle(rows: Record<string, unknown>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ url, body });
    if (url.endsWith("/webmasters/v3/sites")) return Response.json({ siteEntry: [{ siteUrl: "sc-domain:sunny.test", permissionLevel: "siteOwner" }, { siteUrl: "https://x.test/", permissionLevel: "siteUnverifiedUser" }] });
    const key = `${body!.startDate}|${(body!.dimensions as string[]).join(",")}`;
    return Response.json({ rows: rows[key] ?? [] });
  }) as typeof fetch;
  return { fetcher, calls };
}

test("listSearchSites leaves out sites the account can't really see", async () => {
  const { fetcher, calls } = fakeGoogle({});
  assert.deepEqual(await listSearchSites("tok", fetcher), ["sc-domain:sunny.test"]);
  assert.equal(calls.length, 1);
});

test("searchWeek compares the last full week with the one before, and finds the biggest movers", async () => {
  const now = new Date("2027-01-18T09:00:00Z"); // numbers settle 3 days late: 8–14 Jan against 1–7 Jan
  const { fetcher, calls } = fakeGoogle({
    "2027-01-08|": [{ clicks: 120, impressions: 3400, ctr: 0.035, position: 11.5 }],
    "2027-01-01|": [{ clicks: 100, impressions: 3600, ctr: 0.028, position: 12.7 }],
    "2027-01-08|query": [
      { keys: ["sourdough leeds"], clicks: 40, impressions: 500, position: 3 },
      { keys: ["birthday cake"], clicks: 5, impressions: 300, position: 9 },
      { keys: ["new query"], clicks: 8, impressions: 50, position: 6 },
    ],
    "2027-01-01|query": [
      { keys: ["sourdough leeds"], clicks: 26, impressions: 450, position: 4 },
      { keys: ["birthday cake"], clicks: 15, impressions: 320, position: 6 },
    ],
  });
  const week = await searchWeek("tok", "sc-domain:sunny.test", now, fetcher);
  assert.equal(week.range, "8–14 January");
  assert.deepEqual(week.current, { clicks: 120, impressions: 3400, ctr: 0.035, position: 11.5 });
  assert.equal(week.previous.clicks, 100);
  assert.deepEqual(week.up.map((q) => `${q.query}:${q.change}`), ["sourdough leeds:14", "new query:8"]);
  assert.deepEqual(week.down.map((q) => `${q.query}:${q.change}`), ["birthday cake:-10"]);
  assert.ok(calls.every((c) => c.url.includes(encodeURIComponent("sc-domain:sunny.test"))));
  assert.ok(calls.every((c) => c.body!.endDate === (c.body!.startDate === "2027-01-08" ? "2027-01-14" : "2027-01-07")));
});

test("seoWatchSummary reads plainly, with links", () => {
  const summary = seoWatchSummary({
    workspaceName: "Sunny",
    weekOf: "2027-01-18",
    origin: "https://app.test",
    sites: [
      { id: "s1", name: "Sunny Bakery", pages: 4, issues: [{ key: "noindex:index.html", page: "index.html", message: "Hidden from Google (noindex)", severity: "fix" }], added: [{ key: "noindex:index.html", page: "index.html", message: "Hidden from Google (noindex)", severity: "fix" }], fixed: 1 },
      { id: "s2", name: "Tidy site", pages: 2, issues: [], added: [], fixed: 0 },
    ],
    search: [{ site: "sc-domain:sunny.test", range: "8–14 January", current: { clicks: 120, impressions: 3400, ctr: 0.035, position: 11.5 }, previous: { clicks: 100, impressions: 3600, ctr: 0.028, position: 12.7 }, up: [{ query: "sourdough leeds", clicks: 40, change: 14 }], down: [] }],
    searchNote: null,
  });
  assert.equal(summary.heading, "SEO this week: Sunny (week of 18 January)");
  assert.match(summary.summary, /1 new problem/);
  const text = JSON.stringify(summary.sections);
  assert.match(text, /120 clicks \(\+20%\)/);
  assert.match(text, /3,400 impressions \(−6%\)/);
  assert.match(text, /average position 11\.5 \(better by 1\.2\)/);
  assert.match(text, /sourdough leeds/);
  assert.match(text, /New: index\.html: Hidden from Google \(noindex\)/);
  assert.match(text, /1 fixed since last week/);
  assert.match(text, /Tidy site.*No problems found on 2 pages/);
  assert.ok(summary.sections.every((s) => s.link.url.startsWith("https://app.test/")));
});

test("without Search Console the summary says how to add it", () => {
  const summary = seoWatchSummary({ workspaceName: "W", weekOf: "2027-01-18", origin: "https://app.test", sites: [], search: [], searchNote: "Connect Google Search Console in Integrations to see your Google search numbers here." });
  assert.match(JSON.stringify(summary.sections), /Connect Google Search Console/);
  assert.match(summary.summary, /No websites/);
});
