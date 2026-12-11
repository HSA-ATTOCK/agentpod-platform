import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BASE_GOOGLE_SCOPES, GOOGLE_ACCESS, accessForTool, hasAccess, parseAccess, scopesFor } from "../../src/lib/integrations/google/access";
import { SEO_TOOL_NAMES, createGoogleSeoApi, runSeoTool } from "../../src/lib/integrations/google/seo-api";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const NOW = new Date("2026-12-11T10:00:00Z");

type Call = { method: string; url: string; body: unknown; auth: string | null };

/** A stand-in for Google's Search Console, Analytics Admin and Analytics Data APIs. */
function fakeGoogle(overrides: Record<string, (call: Call) => Response> = {}) {
  const calls: Call[] = [];
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const call: Call = {
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init.headers).get("authorization"),
    };
    calls.push(call);
    for (const [pattern, handler] of Object.entries(overrides)) if (url.includes(pattern)) return handler(call);
    if (url === "https://www.googleapis.com/webmasters/v3/sites") {
      return json({ siteEntry: [{ siteUrl: "https://www.bakery.test/", permissionLevel: "siteOwner" }, { siteUrl: "sc-domain:bakery.test", permissionLevel: "siteFullUser" }] });
    }
    if (url.endsWith("/searchAnalytics/query")) {
      const body = call.body as { dimensions?: string[] };
      if (!body.dimensions?.length) return json({ rows: [{ clicks: 1234, impressions: 56789, ctr: 0.02173, position: 14.32 }] });
      return json({
        rows: [
          { keys: ["sourdough near me"], clicks: 120, impressions: 2400, ctr: 0.05, position: 3.24 },
          { keys: ["bakery leeds"], clicks: 80, impressions: 4000, ctr: 0.02, position: 7.9 },
        ],
      });
    }
    if (url.endsWith("/sitemaps")) {
      return json({
        sitemap: [
          { path: "https://www.bakery.test/sitemap.xml", lastSubmitted: "2026-11-01T10:00:00Z", lastDownloaded: "2026-12-09T04:00:00Z", isPending: false, warnings: "1", errors: "0", contents: [{ type: "web", submitted: "24", indexed: "20" }] },
        ],
      });
    }
    if (url === "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect") {
      return json({
        inspectionResult: {
          inspectionResultLink: "https://search.google.com/search-console/inspect?resource_id=x",
          indexStatusResult: {
            verdict: "PASS",
            coverageState: "Submitted and indexed",
            robotsTxtState: "ALLOWED",
            indexingState: "INDEXING_ALLOWED",
            pageFetchState: "SUCCESSFUL",
            lastCrawlTime: "2026-12-05T08:00:00Z",
            googleCanonical: "https://www.bakery.test/menu",
            userCanonical: "https://www.bakery.test/menu",
            sitemap: ["https://www.bakery.test/sitemap.xml"],
          },
        },
      });
    }
    if (url.startsWith("https://analyticsadmin.googleapis.com/v1beta/accountSummaries")) {
      return json({
        accountSummaries: [
          { account: "accounts/1", displayName: "Bakery Ltd", propertySummaries: [{ property: "properties/123456", displayName: "Bakery website" }] },
          { account: "accounts/2", displayName: "Empty account" },
        ],
      });
    }
    if (url === "https://analyticsdata.googleapis.com/v1beta/properties/123456:runReport") {
      return json({
        dimensionHeaders: [{ name: "sessionDefaultChannelGroup" }],
        metricHeaders: [{ name: "sessions", type: "TYPE_INTEGER" }, { name: "engagementRate", type: "TYPE_FLOAT" }],
        rows: [
          { dimensionValues: [{ value: "Organic Search" }], metricValues: [{ value: "820" }, { value: "0.6123" }] },
          { dimensionValues: [{ value: "Direct" }], metricValues: [{ value: "310" }, { value: "0.5" }] },
        ],
        totals: [{ dimensionValues: [{ value: "RESERVED_TOTAL" }], metricValues: [{ value: "1130" }, { value: "0.58" }] }],
        rowCount: 2,
        metadata: { timeZone: "Europe/London" },
      });
    }
    return json({ error: { code: 404, message: `No fake for ${url}` } }, 404);
  };
  return { fetch: fetchImpl as typeof fetch, calls, json };
}

test("google access: Search Console and Analytics are asked for only when wanted, on top of the normal permissions", () => {
  assert.deepEqual(parseAccess("seo"), ["seo"]);
  assert.deepEqual(parseAccess("seo,business,nonsense,seo"), ["seo", "business"]);
  assert.deepEqual(parseAccess(null), []);
  assert.deepEqual(scopesFor([]), BASE_GOOGLE_SCOPES);
  const seo = scopesFor(["seo"]);
  assert.ok(seo.includes("https://www.googleapis.com/auth/webmasters.readonly"));
  assert.ok(seo.includes("https://www.googleapis.com/auth/analytics.readonly"));
  assert.ok(BASE_GOOGLE_SCOPES.every((s) => seo.includes(s)), "keeps Gmail, Drive and Calendar");
  assert.ok(!seo.some((s) => /webmasters$|analytics$|analytics\.edit/.test(s)), "read-only: Baba can't change Search Console or Analytics");
  assert.equal(GOOGLE_ACCESS.seo.label, "Search Console and Analytics");

  assert.equal(accessForTool("search_console_performance"), "seo");
  assert.equal(accessForTool("analytics_report"), "seo");
  assert.equal(accessForTool("gmail_search"), null);
  assert.equal(hasAccess(seo, "seo"), true);
  assert.equal(hasAccess(BASE_GOOGLE_SCOPES, "seo"), false);
  assert.equal(hasAccess(["https://www.googleapis.com/auth/webmasters.readonly"], "seo"), false, "needs both");
  assert.equal(hasAccess(null, "seo"), false);
  for (const name of SEO_TOOL_NAMES) assert.equal(accessForTool(name), "seo", name);
});

test("search console: lists the sites this Google account can see", async () => {
  const google = fakeGoogle();
  const text = await runSeoTool("search_console_sites", {}, createGoogleSeoApi("tok", { fetch: google.fetch, now: () => NOW }));
  assert.match(text, /https:\/\/www\.bakery\.test\/ \(owner\)/);
  assert.match(text, /sc-domain:bakery\.test \(full user\)/);
  assert.equal(google.calls[0].auth, "Bearer tok");
});

test("search console: clicks, impressions, CTR and position for the last 28 days of settled data, with totals", async () => {
  const google = fakeGoogle();
  const text = await runSeoTool("search_console_performance", { site: "sc-domain:bakery.test" }, createGoogleSeoApi("tok", { fetch: google.fetch, now: () => NOW }));
  const [totals, rows] = google.calls;
  assert.equal(rows.url, "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Abakery.test/searchAnalytics/query");
  assert.equal(rows.method, "POST");
  // Search Console data is about 3 days behind
  assert.deepEqual(rows.body, { startDate: "2026-11-11", endDate: "2026-12-08", dimensions: ["query"], type: "web", rowLimit: 25, dataState: "final" });
  assert.deepEqual((totals.body as { dimensions: string[] }).dimensions, []);
  assert.match(text, /sc-domain:bakery\.test, 2026-11-11 to 2026-12-08 \(web search\)/);
  assert.match(text, /Total: 1,234 clicks, 56,789 impressions, CTR 2\.2%, average position 14\.3/);
  assert.match(text, /query \| clicks \| impressions \| CTR \| position/);
  assert.match(text, /sourdough near me \| 120 \| 2,400 \| 5\.0% \| 3\.2/);
});

test("search console: by page or date, filtered, with a chosen date range and size", async () => {
  const google = fakeGoogle();
  const api = createGoogleSeoApi("tok", { fetch: google.fetch, now: () => NOW });
  await runSeoTool(
    "search_console_performance",
    { site: "https://www.bakery.test/", dimensions: ["page", "date"], start_date: "2026-10-01", end_date: "2026-10-31", page_contains: "/menu", query_contains: "cake", country: "gbr", device: "MOBILE", row_limit: 5000, search_type: "image" },
    api,
  );
  const body = google.calls[1].body as Record<string, unknown>;
  assert.equal(google.calls[1].url, "https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fwww.bakery.test%2F/searchAnalytics/query");
  assert.deepEqual(body.dimensions, ["page", "date"]);
  assert.equal(body.startDate, "2026-10-01");
  assert.equal(body.rowLimit, 500, "capped so the answer stays readable");
  assert.equal(body.type, "image");
  assert.deepEqual(body.dimensionFilterGroups, [
    {
      groupType: "and",
      filters: [
        { dimension: "page", operator: "contains", expression: "/menu" },
        { dimension: "query", operator: "contains", expression: "cake" },
        { dimension: "country", operator: "equals", expression: "gbr" },
        { dimension: "device", operator: "equals", expression: "MOBILE" },
      ],
    },
  ]);
});

test("search console: clear messages for wrong input, before anything is sent", async () => {
  const google = fakeGoogle();
  const api = createGoogleSeoApi("tok", { fetch: google.fetch, now: () => NOW });
  await assert.rejects(runSeoTool("search_console_performance", {}, api), /Which site\? Give `site`/);
  await assert.rejects(runSeoTool("search_console_performance", { site: "bakery.test" }, api), /https:\/\/www\.example\.com\/ or sc-domain:example\.com/);
  await assert.rejects(runSeoTool("search_console_performance", { site: "sc-domain:bakery.test", start_date: "1 Oct" }, api), /YYYY-MM-DD/);
  await assert.rejects(runSeoTool("search_console_performance", { site: "sc-domain:bakery.test", start_date: "2026-11-02", end_date: "2026-11-01" }, api), /start_date is after end_date/);
  await assert.rejects(runSeoTool("search_console_performance", { site: "sc-domain:bakery.test", dimensions: ["keyword"] }, api), /query, page, country, device, date, searchAppearance/);
  await assert.rejects(runSeoTool("search_console_performance", { site: "sc-domain:bakery.test", device: "PHONE" }, api), /DESKTOP, MOBILE or TABLET/);
  assert.equal(google.calls.length, 0);
});

test("search console: checks whether Google has indexed a page, and why not", async () => {
  const google = fakeGoogle();
  const api = createGoogleSeoApi("tok", { fetch: google.fetch, now: () => NOW });
  const text = await runSeoTool("search_console_inspect_url", { site: "sc-domain:bakery.test", url: "https://www.bakery.test/menu" }, api);
  assert.deepEqual(google.calls[0].body, { inspectionUrl: "https://www.bakery.test/menu", siteUrl: "sc-domain:bakery.test", languageCode: "en-GB" });
  assert.match(text, /Verdict: PASS/);
  assert.match(text, /Coverage: Submitted and indexed/);
  assert.match(text, /Last crawled: 2026-12-05T08:00:00Z/);
  assert.match(text, /Google's chosen canonical: https:\/\/www\.bakery\.test\/menu/);
  // A page outside the property is refused here (Google would refuse it too)
  await assert.rejects(runSeoTool("search_console_inspect_url", { site: "https://www.bakery.test/", url: "https://other.test/menu" }, api), /isn't part of https:\/\/www\.bakery\.test\//);
  await assert.rejects(runSeoTool("search_console_inspect_url", { site: "sc-domain:bakery.test", url: "https://notbakery.test/" }, api), /isn't part of sc-domain:bakery\.test/);
  assert.equal(google.calls.length, 1);
});

test("search console: sitemaps with when Google last read them and how many pages are indexed", async () => {
  const google = fakeGoogle();
  const text = await runSeoTool("search_console_sitemaps", { site: "https://www.bakery.test/" }, createGoogleSeoApi("tok", { fetch: google.fetch, now: () => NOW }));
  assert.equal(google.calls[0].url, "https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fwww.bakery.test%2F/sitemaps");
  assert.match(text, /https:\/\/www\.bakery\.test\/sitemap\.xml: read by Google 2026-12-09T04:00:00Z; 24 pages submitted, 20 indexed; 1 warning, 0 errors/);
});

test("analytics: lists the Google Analytics properties, then reports on one", async () => {
  const google = fakeGoogle();
  const api = createGoogleSeoApi("tok", { fetch: google.fetch, now: () => NOW });
  const list = await runSeoTool("analytics_properties", {}, api);
  assert.match(list, /Bakery Ltd\n- Bakery website \(property 123456\)/);
  assert.match(list, /Empty account\n- \(no properties\)/);

  const text = await runSeoTool("analytics_report", { property: "properties/123456", dimensions: ["sessionDefaultChannelGroup"], metrics: ["sessions", "engagementRate"] }, api);
  const call = google.calls.at(-1)!;
  assert.equal(call.url, "https://analyticsdata.googleapis.com/v1beta/properties/123456:runReport");
  assert.deepEqual(call.body, {
    dateRanges: [{ startDate: "28daysAgo", endDate: "yesterday" }],
    dimensions: [{ name: "sessionDefaultChannelGroup" }],
    metrics: [{ name: "sessions" }, { name: "engagementRate" }],
    limit: 25,
    orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
    metricAggregations: ["TOTAL"],
  });
  assert.match(text, /property 123456, 28daysAgo to yesterday \(Europe\/London\)/);
  assert.match(text, /sessionDefaultChannelGroup \| sessions \| engagementRate/);
  assert.match(text, /Organic Search \| 820 \| 0\.61/);
  assert.match(text, /Total \| 1,130 \| 0\.58/);
});

test("analytics: sensible defaults and checks on names", async () => {
  const google = fakeGoogle();
  const api = createGoogleSeoApi("tok", { fetch: google.fetch, now: () => NOW });
  await runSeoTool("analytics_report", { property: "123456", start_date: "2026-11-01", end_date: "2026-11-30", order_by: "date", dimensions: ["date"] }, api);
  const body = google.calls[0].body as Record<string, unknown>;
  assert.deepEqual(body.metrics, [{ name: "sessions" }, { name: "totalUsers" }, { name: "screenPageViews" }]);
  assert.deepEqual(body.dateRanges, [{ startDate: "2026-11-01", endDate: "2026-11-30" }]);
  assert.deepEqual(body.orderBys, [{ dimension: { dimensionName: "date" } }], "by date: oldest first");
  await assert.rejects(runSeoTool("analytics_report", {}, api), /Which property\?/);
  await assert.rejects(runSeoTool("analytics_report", { property: "UA-1234-1" }, api), /Universal Analytics .* stopped/);
  await assert.rejects(runSeoTool("analytics_report", { property: "123", metrics: ["sessions; drop"] }, api), /isn't a Google Analytics metric name/);
  await assert.rejects(runSeoTool("analytics_report", { property: "123", metrics: Array(11).fill("sessions") }, api), /at most 10 metrics/);
  await assert.rejects(runSeoTool("analytics_report", { property: "123", start_date: "last month" }, api), /YYYY-MM-DD, today, yesterday or NdaysAgo/);
  assert.equal(google.calls.length, 1);
});

test("google errors become plain next steps (missing permission, API switched off, no access to the site)", async () => {
  const scopes = fakeGoogle({
    "/webmasters/v3/sites": ({}) =>
      new Response(JSON.stringify({ error: { code: 403, message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED" } }), { status: 403 }),
  });
  await assert.rejects(
    runSeoTool("search_console_sites", {}, createGoogleSeoApi("tok", { fetch: scopes.fetch })),
    /request_connection with service "google" and access \["seo"\]/,
  );

  const disabled = fakeGoogle({
    "analyticsadmin.googleapis.com": () =>
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: "Google Analytics Admin API has not been used in project 123 before or it is disabled.",
            status: "PERMISSION_DENIED",
            details: [
              {
                "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                reason: "SERVICE_DISABLED",
                metadata: { activationUrl: "https://console.developers.google.com/apis/api/analyticsadmin.googleapis.com/overview?project=123", serviceTitle: "Google Analytics Admin API" },
              },
            ],
          },
        }),
        { status: 403 },
      ),
  });
  await assert.rejects(
    runSeoTool("analytics_properties", {}, createGoogleSeoApi("tok", { fetch: disabled.fetch })),
    /Google Analytics Admin API is switched off in this workspace's Google Cloud project\. Turn it on here: https:\/\/console\.developers\.google\.com\/apis\/api\/analyticsadmin\.googleapis\.com\/overview\?project=123/,
  );

  // A link to anywhere else is left out
  const odd = fakeGoogle({
    "/sitemaps": () =>
      new Response(JSON.stringify({ error: { code: 403, message: "x", details: [{ reason: "SERVICE_DISABLED", metadata: { activationUrl: "https://evil.test/", serviceTitle: "Search Console API" } }] } }), { status: 403 }),
  });
  await assert.rejects(
    runSeoTool("search_console_sitemaps", { site: "sc-domain:bakery.test" }, createGoogleSeoApi("tok", { fetch: odd.fetch })),
    (error: Error) => /switched off/.test(error.message) && !/evil/.test(error.message),
  );

  const noSite = fakeGoogle({
    "/searchAnalytics/query": () =>
      new Response(JSON.stringify({ error: { code: 403, message: "User does not have sufficient permission for site 'sc-domain:other.test'." } }), { status: 403 }),
  });
  await assert.rejects(
    runSeoTool("search_console_performance", { site: "sc-domain:other.test" }, createGoogleSeoApi("tok", { fetch: noSite.fetch, now: () => NOW })),
    /can't see sc-domain:other\.test in Search Console\. Check the address with search_console_sites/,
  );

  const busy = fakeGoogle({ "/webmasters/v3/sites": () => new Response("{}", { status: 429 }) });
  await assert.rejects(runSeoTool("search_console_sites", {}, createGoogleSeoApi("tok", { fetch: busy.fetch })), /Google's limit for this was reached/);

  const offline = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
  await assert.rejects(runSeoTool("search_console_sites", {}, createGoogleSeoApi("tok", { fetch: offline })), /Couldn't reach Google/);
});

test("baba: the SEO tools are defined for Baba, read-only, and wired to the Google connection", () => {
  const defs = read("baba/google-tools.mjs");
  for (const name of SEO_TOOL_NAMES) assert.match(defs, new RegExp(`name: "${name}"`), name);
  assert.match(defs, /search_console_\* and analytics_\*/);
  const tools = read("src/lib/integrations/google/tools.ts");
  assert.match(tools, /GOOGLE_TOOL_NAMES = new Set\(\[[^\]]*\.\.\.SEO_TOOL_NAMES,[^\]]*\]\)/, "Baba's Google tools include them");
  assert.match(tools, /if \(SEO_TOOL_NAMES\.has\(name\)\) return \{ text: await runSeoTool\(name, input, createGoogleSeoApi\(token\)\)/);
  assert.match(tools, /hasAccess\(auth\.scopes, access\)/, "checks the account's permissions before calling Google");
  const approvals = tools.match(/NEEDS_APPROVAL = new Set\(\[([^\]]*)\]\)/)![1];
  assert.doesNotMatch(approvals, /search_console|analytics/, "reading needs no approval");
  const connect = read("src/app/api/integrations/google/connect/route.ts");
  assert.match(connect, /parseAccess\(url\.searchParams\.get\("access"\)\)/);
  const connection = read("baba/connection-tools.mjs");
  assert.match(connection, /access: \{\s*type: "array",\s*items: \{ type: "string", enum: \["seo", "business", "pages"\] \}/);
});
