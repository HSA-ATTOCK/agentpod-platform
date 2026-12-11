import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { accessForTool } from "../../src/lib/integrations/google/access";
import {
  BUSINESS_NEEDS_APPROVAL,
  BUSINESS_TOOL_NAMES,
  businessApprovalSummary,
  createBusinessProfileApi,
  recentReviews,
  runBusinessTool,
} from "../../src/lib/integrations/google/business-api";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const NOW = new Date("2026-12-11T10:00:00Z");
const LOC = "accounts/111/locations/222";

type Call = { method: string; url: string; body: unknown };

/** A stand-in for Google's Business Profile APIs. */
function fakeGoogle(overrides: Record<string, (call: Call) => Response> = {}) {
  const calls: Call[] = [];
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const call: Call = { method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    for (const [pattern, handler] of Object.entries(overrides)) if (url.includes(pattern)) return handler(call);
    if (url === "https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20") {
      return json({ accounts: [{ name: "accounts/111", accountName: "Bakery Ltd" }] });
    }
    if (url.startsWith("https://mybusinessbusinessinformation.googleapis.com/v1/accounts/111/locations?")) {
      return json({
        locations: [
          {
            name: "locations/222",
            title: "Bakery Leeds",
            storefrontAddress: { addressLines: ["1 High St"], locality: "Leeds", postalCode: "LS1 1AA" },
            phoneNumbers: { primaryPhone: "0113 000 0000" },
            websiteUri: "https://www.bakery.test/",
            regularHours: {
              periods: [
                { openDay: "MONDAY", openTime: { hours: 9 }, closeDay: "MONDAY", closeTime: { hours: 17, minutes: 30 } },
                { openDay: "FRIDAY", openTime: { hours: 18 }, closeDay: "SATURDAY", closeTime: { hours: 2 } },
              ],
            },
            specialHours: { specialHourPeriods: [{ startDate: { year: 2026, month: 12, day: 25 }, closed: true }] },
            metadata: { mapsUri: "https://maps.google.com/?cid=1" },
          },
        ],
      });
    }
    if (url.startsWith(`https://mybusiness.googleapis.com/v4/${LOC}/reviews?`)) {
      return json({
        averageRating: 4.3,
        totalReviewCount: 57,
        reviews: [
          { reviewId: "r2", reviewer: { displayName: "Bob" }, starRating: "TWO", comment: "Queue far too long", createTime: "2026-12-11T08:00:00Z", updateTime: "2026-12-11T08:00:00Z" },
          {
            reviewId: "r1",
            reviewer: { displayName: "Ann B" },
            starRating: "FIVE",
            comment: "Lovely bread",
            createTime: "2026-12-09T09:00:00Z",
            updateTime: "2026-12-09T09:00:00Z",
            reviewReply: { comment: "Thank you Ann!", updateTime: "2026-12-09T10:00:00Z" },
          },
        ],
      });
    }
    if (url === `https://mybusiness.googleapis.com/v4/${LOC}/reviews/r2/reply`) return json({ comment: (call.body as { comment?: string })?.comment ?? "" });
    if (url === `https://mybusiness.googleapis.com/v4/${LOC}/reviews/r1/reply`) return json({});
    if (url.startsWith("https://mybusinessbusinessinformation.googleapis.com/v1/locations/222?updateMask=")) return json({ name: "locations/222" });
    if (url === `https://mybusiness.googleapis.com/v4/${LOC}/localPosts?pageSize=10`) {
      return json({ localPosts: [{ summary: "Mince pies are back!", state: "LIVE", createTime: "2026-12-01T09:00:00Z", searchUrl: "https://local.google.com/place?post=1" }] });
    }
    if (url === `https://mybusiness.googleapis.com/v4/${LOC}/localPosts`) return json({ name: `${LOC}/localPosts/9`, state: "PROCESSING", searchUrl: "https://local.google.com/place?post=9" });
    if (url.startsWith("https://businessprofileperformance.googleapis.com/v1/locations/222:fetchMultiDailyMetricsTimeSeries?")) {
      const series = (metric: string, values: (string | undefined)[]) => ({ dailyMetric: metric, timeSeries: { datedValues: values.map((value) => (value === undefined ? { date: {} } : { date: {}, value })) } });
      return json({
        multiDailyMetricTimeSeries: [
          {
            dailyMetricTimeSeries: [
              series("BUSINESS_IMPRESSIONS_DESKTOP_MAPS", ["10", "5"]),
              series("BUSINESS_IMPRESSIONS_DESKTOP_SEARCH", ["100"]),
              series("BUSINESS_IMPRESSIONS_MOBILE_MAPS", ["40", undefined]),
              series("BUSINESS_IMPRESSIONS_MOBILE_SEARCH", ["300"]),
              series("CALL_CLICKS", ["3", "4"]),
              series("WEBSITE_CLICKS", ["12"]),
              series("BUSINESS_DIRECTION_REQUESTS", ["7"]),
              series("BUSINESS_CONVERSATIONS", [undefined]),
              series("BUSINESS_BOOKINGS", ["1"]),
            ],
          },
        ],
      });
    }
    return json({ error: { code: 404, message: `No fake for ${call.method} ${url}` } }, 404);
  };
  return { fetch: fetchImpl as typeof fetch, calls };
}

const api = (google: ReturnType<typeof fakeGoogle>) => createBusinessProfileApi("tok", { fetch: google.fetch, now: () => NOW });

test("business profile: its tools need the Business Profile permission, and every change needs approval", () => {
  for (const name of BUSINESS_TOOL_NAMES) assert.equal(accessForTool(name), "business", name);
  assert.deepEqual([...BUSINESS_NEEDS_APPROVAL].sort(), [
    "business_profile_create_post",
    "business_profile_delete_reply",
    "business_profile_reply_review",
    "business_profile_update_hours",
  ]);
  for (const name of BUSINESS_NEEDS_APPROVAL) assert.ok(BUSINESS_TOOL_NAMES.has(name), name);
});

test("business profile: lists the profiles with address, phone, website and opening hours", async () => {
  const google = fakeGoogle();
  const text = await runBusinessTool("business_profile_locations", {}, api(google));
  assert.match(text, /Bakery Ltd/);
  assert.match(text, /- Bakery Leeds \(location accounts\/111\/locations\/222\)/);
  assert.match(text, /Address: 1 High St, Leeds, LS1 1AA/);
  assert.match(text, /Phone: 0113 000 0000/);
  assert.match(text, /Hours: Monday 09:00–17:30; Friday 18:00–02:00 \(next day\); other days closed/);
  assert.match(text, /Special days: 2026-12-25 closed/);
  assert.ok(google.calls[1].url.includes("readMask=name%2Ctitle%2CstorefrontAddress%2CphoneNumbers%2CwebsiteUri%2CregularHours%2CspecialHours%2Cmetadata"));
});

test("business profile: reviews, newest first, with the rating and whether each has a reply", async () => {
  const google = fakeGoogle();
  const text = await runBusinessTool("business_profile_reviews", { location: LOC }, api(google));
  assert.equal(google.calls[0].url, `https://mybusiness.googleapis.com/v4/${LOC}/reviews?pageSize=50&orderBy=updateTime+desc`);
  assert.match(text, /Average 4\.3 from 57 reviews/);
  assert.match(text, /\[r2\] 2★ Bob, 2026-12-11: "Queue far too long"\n {2}No reply yet\./);
  assert.match(text, /\[r1\] 5★ Ann B, 2026-12-09: "Lovely bread"\n {2}Your reply: "Thank you Ann!"/);
  const unanswered = await runBusinessTool("business_profile_reviews", { location: LOC, only_unanswered: true }, api(fakeGoogle()));
  assert.match(unanswered, /\[r2\]/);
  assert.doesNotMatch(unanswered, /\[r1\]/);
});

test("business profile: replying to a review sends exactly the approved text", async () => {
  const google = fakeGoogle();
  const text = await runBusinessTool("business_profile_reply_review", { location: LOC, review_id: "r2", comment: "Sorry Bob, we've added a second till." }, api(google));
  assert.equal(google.calls[0].method, "PUT");
  assert.equal(google.calls[0].url, `https://mybusiness.googleapis.com/v4/${LOC}/reviews/r2/reply`);
  assert.deepEqual(google.calls[0].body, { comment: "Sorry Bob, we've added a second till." });
  assert.match(text, /Reply posted/);
  const summary = businessApprovalSummary("business_profile_reply_review", { location: LOC, review_id: "r2", reviewer: "Bob", comment: "Sorry Bob, we've added a second till." });
  assert.match(summary, /^Reply publicly to a Google review/);
  assert.match(summary, /Review: r2 by Bob/);
  assert.match(summary, /Reply \(anyone can see it\):\nSorry Bob, we've added a second till\./);

  await runBusinessTool("business_profile_delete_reply", { location: LOC, review_id: "r1" }, api(google));
  assert.equal(google.calls[1].method, "DELETE");
});

test("business profile: opening hours become Google's format, overnight and special days included", async () => {
  const google = fakeGoogle();
  const input = {
    location: LOC,
    regular_hours: [
      { day: "monday", open: "09:00", close: "17:30" },
      { day: "FRIDAY", open: "18:00", close: "02:00" },
      { day: "SATURDAY", open: "00:00", close: "24:00" },
    ],
    special_hours: [
      { date: "2026-12-25", closed: true },
      { date: "2026-12-24", open: "09:00", close: "13:00" },
    ],
  };
  const text = await runBusinessTool("business_profile_update_hours", input, api(google));
  const call = google.calls[0];
  assert.equal(call.method, "PATCH");
  assert.equal(call.url, "https://mybusinessbusinessinformation.googleapis.com/v1/locations/222?updateMask=regularHours%2CspecialHours");
  assert.deepEqual(call.body, {
    regularHours: {
      periods: [
        { openDay: "MONDAY", openTime: { hours: 9, minutes: 0 }, closeDay: "MONDAY", closeTime: { hours: 17, minutes: 30 } },
        { openDay: "FRIDAY", openTime: { hours: 18, minutes: 0 }, closeDay: "SATURDAY", closeTime: { hours: 2, minutes: 0 } },
        { openDay: "SATURDAY", openTime: { hours: 0, minutes: 0 }, closeDay: "SATURDAY", closeTime: { hours: 24, minutes: 0 } },
      ],
    },
    specialHours: {
      specialHourPeriods: [
        { startDate: { year: 2026, month: 12, day: 25 }, endDate: { year: 2026, month: 12, day: 25 }, closed: true },
        { startDate: { year: 2026, month: 12, day: 24 }, endDate: { year: 2026, month: 12, day: 24 }, openTime: { hours: 9, minutes: 0 }, closeTime: { hours: 13, minutes: 0 } },
      ],
    },
  });
  assert.match(text, /Opening hours updated/);

  const summary = businessApprovalSummary("business_profile_update_hours", input);
  assert.match(summary, /New weekly hours \(these replace all the current ones\):/);
  assert.match(summary, /Monday 09:00–17:30\nTuesday closed\nWednesday closed\nThursday closed\nFriday 18:00–02:00 \(next day\)\nSaturday open 24 hours\nSunday closed/);
  assert.match(summary, /2026-12-25 closed\n2026-12-24 09:00–13:00/);
});

test("business profile: wrong hours are refused before anything changes", async () => {
  const google = fakeGoogle();
  const run = (input: Record<string, unknown>) => runBusinessTool("business_profile_update_hours", { location: LOC, ...input }, api(google));
  await assert.rejects(run({}), /Give regular_hours, special_hours or both/);
  await assert.rejects(run({ regular_hours: [{ day: "Funday", open: "09:00", close: "17:00" }] }), /MONDAY … SUNDAY/);
  await assert.rejects(run({ regular_hours: [{ day: "MONDAY", open: "9am", close: "17:00" }] }), /HH:MM/);
  await assert.rejects(run({ regular_hours: [{ day: "MONDAY", open: "09:00", close: "09:00" }] }), /opens and closes at the same time/);
  await assert.rejects(run({ special_hours: [{ date: "25/12/2026", closed: true }] }), /YYYY-MM-DD/);
  await assert.rejects(run({ special_hours: [{ date: "2026-12-24" }] }), /closed: true, or open and close/);
  await assert.rejects(runBusinessTool("business_profile_reviews", { location: "locations/222" }, api(google)), /accounts\/…\/locations\/…/);
  assert.equal(google.calls.length, 0);
});

test("business profile: posts are listed and published with an optional button and photo", async () => {
  const google = fakeGoogle();
  const list = await runBusinessTool("business_profile_posts", { location: LOC }, api(google));
  assert.match(list, /2026-12-01 \(LIVE\): Mince pies are back!/);

  const input = { location: LOC, summary: "Christmas orders are open.", button: "ORDER", button_url: "https://www.bakery.test/order", photo_url: "https://www.bakery.test/pies.jpg" };
  const text = await runBusinessTool("business_profile_create_post", input, api(google));
  assert.deepEqual(google.calls[1].body, {
    languageCode: "en-GB",
    topicType: "STANDARD",
    summary: "Christmas orders are open.",
    callToAction: { actionType: "ORDER", url: "https://www.bakery.test/order" },
    media: [{ mediaFormat: "PHOTO", sourceUrl: "https://www.bakery.test/pies.jpg" }],
  });
  assert.match(text, /Post sent to Google \(PROCESSING\)/);
  const summary = businessApprovalSummary("business_profile_create_post", input);
  assert.match(summary, /^Publish a post on your Google Business Profile/);
  assert.match(summary, /Christmas orders are open\.\n\nButton: Order → https:\/\/www\.bakery\.test\/order\nPhoto: https:\/\/www\.bakery\.test\/pies\.jpg/);

  await assert.rejects(runBusinessTool("business_profile_create_post", { location: LOC, summary: "x".repeat(1501) }, api(google)), /1,500 characters/);
  await assert.rejects(runBusinessTool("business_profile_create_post", { location: LOC, summary: "Hi", button: "ORDER" }, api(google)), /button_url/);
  await assert.rejects(runBusinessTool("business_profile_create_post", { location: LOC, summary: "Hi", photo_url: "http://x.test/a.jpg" }, api(google)), /https/);
  assert.equal(google.calls.length, 2);
});

test("business profile: how often people found the business and what they did", async () => {
  const google = fakeGoogle();
  const text = await runBusinessTool("business_profile_insights", { location: LOC }, api(google));
  const url = new URL(google.calls[0].url);
  assert.equal(url.pathname, "/v1/locations/222:fetchMultiDailyMetricsTimeSeries");
  assert.equal(url.searchParams.getAll("dailyMetrics").length, 9);
  assert.equal(url.searchParams.get("dailyRange.start_date.year"), "2026");
  assert.equal(url.searchParams.get("dailyRange.start_date.month"), "11");
  assert.equal(url.searchParams.get("dailyRange.start_date.day"), "11");
  assert.equal(url.searchParams.get("dailyRange.end_date.day"), "8");
  assert.match(text, /2026-11-11 to 2026-12-08/);
  assert.match(text, /Seen on Google: 455 times \(Search 400, Maps 55\)/);
  assert.match(text, /Calls: 7/);
  assert.match(text, /Website clicks: 12/);
  assert.match(text, /Direction requests: 7/);
  assert.match(text, /Messages: 0/);
  assert.match(text, /Bookings: 1/);
});

test("business profile: new reviews for the morning briefing", async () => {
  const google = fakeGoogle();
  const found = await recentReviews(api(google), Date.parse("2026-12-10T10:00:00Z"));
  assert.deepEqual(found, [{ title: "Bakery Leeds", reviews: [{ stars: 2, author: "Bob", text: "Queue far too long", replied: false }] }]);
});

test("business profile: Google's errors become plain next steps", async () => {
  const quota = fakeGoogle({
    "mybusinessaccountmanagement.googleapis.com": () =>
      new Response(JSON.stringify({ error: { code: 429, message: "Quota exceeded for quota metric 'Requests' and limit 'Requests per minute'", status: "RESOURCE_EXHAUSTED" } }), { status: 429 }),
  });
  await assert.rejects(runBusinessTool("business_profile_locations", {}, api(quota)), /isn't approved for the Business Profile APIs yet/);

  const scopes = fakeGoogle({
    "mybusinessaccountmanagement.googleapis.com": () => new Response(JSON.stringify({ error: { code: 403, message: "Request had insufficient authentication scopes." } }), { status: 403 }),
  });
  await assert.rejects(runBusinessTool("business_profile_locations", {}, api(scopes)), /request_connection with service "google" and access \["business"\]/);

  const notManager = fakeGoogle({
    "/reviews?": () => new Response(JSON.stringify({ error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED" } }), { status: 403 }),
  });
  await assert.rejects(runBusinessTool("business_profile_reviews", { location: LOC }, api(notManager)), /owner or manager of this Business Profile/);

  const gone = fakeGoogle({ "/reviews/r9/reply": () => new Response(JSON.stringify({ error: { code: 404, message: "Requested entity was not found." } }), { status: 404 }) });
  await assert.rejects(runBusinessTool("business_profile_reply_review", { location: LOC, review_id: "r9", comment: "Thanks" }, api(gone)), /wasn't found/);
});

test("baba: Business Profile tools are defined, ask for approval, and the briefing shows new reviews", () => {
  const defs = read("baba/google-tools.mjs");
  for (const name of BUSINESS_TOOL_NAMES) assert.match(defs, new RegExp(`name: "${name}"`), name);
  for (const name of BUSINESS_NEEDS_APPROVAL) assert.match(defs.match(/GOOGLE_APPROVAL_TOOLS = \[([^\]]*)\]/)![1], new RegExp(`"${name}"`), name);
  const tools = read("src/lib/integrations/google/tools.ts");
  assert.match(tools, /NEEDS_APPROVAL = new Set\(\["gmail_send", "calendar_create_event", \.\.\.BUSINESS_NEEDS_APPROVAL\]\)/);
  assert.match(tools, /if \(BUSINESS_TOOL_NAMES\.has\(name\)\) return businessApprovalSummary\(name, input\)/);
  const briefing = read("src/lib/briefing/briefing.ts");
  assert.match(briefing, /part\("your Google reviews", \(\) => reviews\(workspaceId\)\)/);
  assert.match(briefing, /hasAccess\(account\.scopes, "business"\)/);
});

test("integrations: each Google account shows Business Profile access, with a button to allow it", () => {
  const page = read("src/app/(app)/(pages)/integrations/page.tsx");
  assert.match(page, /business: hasAccess\(r\.scopes, "business"\)/);
  const view = read("src/components/pages/integrations-view.tsx");
  assert.match(view, /const ALLOW_GOOGLE_BUSINESS = `\$\{CONNECT_GOOGLE\}&access=business`/);
  assert.match(view, /\{account\.business && <Badge>Business Profile<\/Badge>\}/);
  assert.match(view, /!account\.business && googleConfigured[\s\S]*?href=\{ALLOW_GOOGLE_BUSINESS\}[\s\S]*?Allow Business Profile/);
  const cards = read("src/components/ask/connect-cards.tsx");
  assert.match(cards, /Business Profile[^"]*Performance API/);
});
