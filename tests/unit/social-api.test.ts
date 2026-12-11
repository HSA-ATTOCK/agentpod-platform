import assert from "node:assert/strict";
import { test } from "node:test";
import {
  META_GRAPH,
  SOCIAL_NEEDS_APPROVAL,
  SOCIAL_TOOL_NAMES,
  createLinkedInApi,
  createMetaApi,
  linkedInText,
  parsePost,
  publishPost,
  socialApprovalSummary,
} from "../../src/lib/integrations/social-api";

const NOW = new Date("2026-12-11T10:00:00Z");

type Call = { method: string; url: string; headers: Record<string, string>; body: string | Uint8Array | undefined };

/** A stand-in for Facebook's Graph API and LinkedIn's API. `routes` answer by "METHOD url-prefix". */
function fake(routes: Record<string, (call: Call) => Response>) {
  const calls: Call[] = [];
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init.body === "string" || init.body instanceof Uint8Array ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : undefined;
    const call: Call = { method: init.method ?? "GET", url, headers, body };
    calls.push(call);
    const key = Object.keys(routes).find((k) => {
      const [method, prefix] = k.split(" ");
      return method === call.method && url.startsWith(prefix);
    });
    if (!key) return new Response(JSON.stringify({ error: { message: `No fake for ${call.method} ${url}` } }), { status: 404 });
    return routes[key](call);
  };
  return { fetch: fetchImpl as typeof fetch, calls };
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
const form = (call: Call) => Object.fromEntries(new URLSearchParams(String(call.body)));
const noSleep = async () => {};

// ---- Checking what will be posted ----

test("social: posting is the only tool that needs approval", () => {
  assert.deepEqual([...SOCIAL_TOOL_NAMES].sort(), ["social_accounts", "social_cancel_post", "social_post", "social_scheduled_posts"]);
  assert.deepEqual([...SOCIAL_NEEDS_APPROVAL], ["social_post"]);
});

test("social: a post is checked against each network's rules before anything is sent", () => {
  const ok = parsePost({ network: "Facebook", account: "My Bakery", text: "Open late on Friday!", link: "https://bakery.test/xmas" }, NOW);
  assert.deepEqual(ok, { network: "facebook", account: "My Bakery", company: undefined, text: "Open late on Friday!", link: "https://bakery.test/xmas", linkTitle: undefined, photoUrl: undefined, publishAt: null });

  const bad = (input: Record<string, unknown>, pattern: RegExp) => assert.throws(() => parsePost(input, NOW), pattern);
  bad({ network: "tiktok", text: "Hi" }, /facebook, instagram or linkedin/);
  bad({ network: "facebook", text: "  " }, /Give `text`/);
  bad({ network: "instagram", text: "Hi" }, /Instagram needs a photo/);
  bad({ network: "instagram", text: "x".repeat(2201), photo_url: "https://bakery.test/a.jpg" }, /2,200 characters/);
  bad({ network: "instagram", text: Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(" "), photo_url: "https://bakery.test/a.jpg" }, /30 hashtags/);
  bad({ network: "linkedin", text: "x".repeat(3001) }, /3,000 characters/);
  bad({ network: "facebook", text: "Hi", photo_url: "http://bakery.test/a.jpg" }, /photo_url must be a full https:\/\/ link/);
  bad({ network: "facebook", text: "Hi", link: "bakery" }, /link must be a full https?:\/\//);
  bad({ network: "facebook", text: "Hi", publish_at: "2026-12-20T09:00" }, /UTC offset/);
  bad({ network: "facebook", text: "Hi", publish_at: "2026-12-11T09:00:00Z" }, /in the future/);
  bad({ network: "facebook", text: "Hi", publish_at: "2027-07-01T09:00:00Z" }, /180 days/);
  bad({ network: "facebook", text: "Hi", company: "Acme" }, /company is only for LinkedIn/);

  const later = parsePost({ network: "linkedin", text: "Hi", publish_at: "2026-12-20T09:00:00+01:00", company: "Acme Ltd" }, NOW);
  assert.equal(later.publishAt, "2026-12-20T08:00:00.000Z");
  assert.equal(later.company, "Acme Ltd");

  // After approval: a time a little in the past posts straight away; long past is refused
  assert.equal(parsePost({ network: "facebook", text: "Hi", publish_at: "2026-12-11T09:50:00Z" }, NOW, { lateByMs: 15 * 60_000 }).publishAt, null);
  assert.throws(() => parsePost({ network: "facebook", text: "Hi", publish_at: "2026-12-11T09:00:00Z" }, NOW, { lateByMs: 15 * 60_000 }), /has passed/);
});

test("social: LinkedIn text keeps its brackets and symbols, and hashtags stay hashtags", () => {
  assert.equal(linkedInText("Hello (world) #Christmas2026 @you_too *now* [x] {y} <z> | ~ \\ # alone"), "Hello \\(world\\) {hashtag|\\#|Christmas2026} \\@you\\_too \\*now\\* \\[x\\] \\{y\\} \\<z\\> \\| \\~ \\\\ \\# alone");
  assert.equal(linkedInText("#mince_pies"), "{hashtag|\\#|mince\\_pies}");
});

test("social: the approval card shows where, when and exactly what will be public", () => {
  const now = socialApprovalSummary("social_post", { network: "facebook", account: "My Bakery", text: "Open late on Friday!", link: "https://bakery.test/xmas", photo_url: "https://bakery.test/a.jpg" }, NOW);
  assert.equal(
    now,
    "Post on Facebook now\nPage: My Bakery\n(Public: anyone can see it.)\n\nOpen late on Friday!\n\nLink: https://bakery.test/xmas\nPhoto: https://bakery.test/a.jpg",
  );
  const later = socialApprovalSummary("social_post", { network: "instagram", account: "@bakery", text: "Pies!", photo_url: "https://bakery.test/a.jpg", publish_at: "2026-12-20T09:00:00+01:00" }, NOW);
  assert.match(later, /^Schedule a post on Instagram for 2026-12-20 09:00 \(UTC\+01:00\)\nAccount: @bakery\n/);
  const company = socialApprovalSummary("social_post", { network: "linkedin", account: "Jane Doe", company: "Acme Ltd", text: "We're hiring" }, NOW);
  assert.match(company, /^Post on LinkedIn now\nAs: the company page Acme Ltd \(through Jane Doe\)\n/);
  assert.match(socialApprovalSummary("social_post", { network: "instagram", text: "No photo" }, NOW), /can't be sent as it is: Instagram needs a photo/);
});

// ---- Facebook and Instagram ----

test("meta: lists the Pages a login manages, with each Page's own key and Instagram account", async () => {
  const graph = fake({
    [`GET ${META_GRAPH}/me/accounts`]: () =>
      json({
        data: [
          { id: "111", name: "My Bakery", access_token: "page-token-1", instagram_business_account: { id: "1784", username: "bakery" } },
          { id: "222", name: "Side Project", access_token: "page-token-2" },
        ],
      }),
  });
  const pages = await createMetaApi({ fetch: graph.fetch }).pages("user-token");
  assert.deepEqual(pages, [
    { id: "111", name: "My Bakery", token: "page-token-1", instagram: { id: "1784", username: "bakery" } },
    { id: "222", name: "Side Project", token: "page-token-2", instagram: null },
  ]);
  assert.equal(graph.calls[0].headers.authorization, "Bearer user-token");
  assert.doesNotMatch(graph.calls[0].url, /user-token/, "keys stay out of addresses");
});

test("meta: a short sign-in is swapped for a long one without putting the secret in the address", async () => {
  const graph = fake({ [`POST ${META_GRAPH}/oauth/access_token`]: () => json({ access_token: "long-token", expires_in: 5_184_000 }) });
  const long = await createMetaApi({ fetch: graph.fetch }).exchangeLongLived({ id: "app-id", secret: "app-secret" }, "short-token");
  assert.equal(long, "long-token");
  assert.deepEqual(form(graph.calls[0]), { grant_type: "fb_exchange_token", client_id: "app-id", client_secret: "app-secret", fb_exchange_token: "short-token" });
  assert.equal(graph.calls[0].url, `${META_GRAPH}/oauth/access_token`);
});

test("meta: a Facebook post goes to the Page's feed, or as a photo with the text as its caption", async () => {
  const graph = fake({
    [`POST ${META_GRAPH}/111/feed`]: () => json({ id: "111_999" }),
    [`POST ${META_GRAPH}/111/photos`]: () => json({ id: "555", post_id: "111_777" }),
  });
  const target = { network: "facebook" as const, pageId: "111", token: "page-token-1" };
  const text = await publishPost(parsePost({ network: "facebook", text: "Open late!", link: "https://bakery.test/xmas" }, NOW), target, { fetch: graph.fetch });
  assert.deepEqual(text, { id: "111_999", url: "https://www.facebook.com/111_999" });
  assert.deepEqual(form(graph.calls[0]), { message: "Open late!", link: "https://bakery.test/xmas" });
  assert.equal(graph.calls[0].headers.authorization, "Bearer page-token-1");

  const photo = await publishPost(parsePost({ network: "facebook", text: "Open late!", link: "https://bakery.test/xmas", photo_url: "https://bakery.test/a.jpg" }, NOW), target, { fetch: graph.fetch });
  assert.deepEqual(photo, { id: "111_777", url: "https://www.facebook.com/111_777" });
  assert.deepEqual(form(graph.calls[1]), { url: "https://bakery.test/a.jpg", caption: "Open late!\n\nhttps://bakery.test/xmas" });
});

test("meta: an Instagram post waits for Instagram to fetch the photo, then publishes it", async () => {
  let checks = 0;
  const graph = fake({
    [`POST ${META_GRAPH}/1784/media_publish`]: () => json({ id: "media-1" }),
    [`POST ${META_GRAPH}/1784/media`]: () => json({ id: "container-1" }),
    [`GET ${META_GRAPH}/container-1?fields=status_code`]: () => json({ status_code: ++checks < 2 ? "IN_PROGRESS" : "FINISHED" }),
    [`GET ${META_GRAPH}/media-1?fields=permalink`]: () => json({ permalink: "https://www.instagram.com/p/abc/" }),
  });
  const post = parsePost({ network: "instagram", text: "Pies are back #baking", photo_url: "https://bakery.test/a.jpg" }, NOW);
  const result = await publishPost(post, { network: "instagram", igUserId: "1784", token: "page-token-1" }, { fetch: graph.fetch, sleep: noSleep });
  assert.deepEqual(result, { id: "media-1", url: "https://www.instagram.com/p/abc/" });
  assert.deepEqual(form(graph.calls[0]), { image_url: "https://bakery.test/a.jpg", caption: "Pies are back #baking" });
  assert.equal(checks, 2);
  assert.deepEqual(form(graph.calls.find((c) => c.url.endsWith("/media_publish"))!), { creation_id: "container-1" });

  const broken = fake({
    [`POST ${META_GRAPH}/1784/media`]: () => json({ id: "container-2" }),
    [`GET ${META_GRAPH}/container-2?fields=status_code`]: () => json({ status_code: "ERROR" }),
  });
  await assert.rejects(publishPost(post, { network: "instagram", igUserId: "1784", token: "t" }, { fetch: broken.fetch, sleep: noSleep }), /Instagram couldn't use the photo/);
  assert.equal(broken.calls.filter((c) => c.url.endsWith("/media_publish")).length, 0, "nothing is published");
});

test("meta: Facebook's errors become plain next steps", async () => {
  const post = parsePost({ network: "facebook", text: "Hi" }, NOW);
  const target = { network: "facebook" as const, pageId: "111", token: "t" };
  const failWith = (error: Record<string, unknown>, status = 400) => fake({ [`POST ${META_GRAPH}/111/feed`]: () => json({ error }, status) }).fetch;
  await assert.rejects(publishPost(post, target, { fetch: failWith({ code: 190, message: "Error validating access token" }) }), /Reconnect Facebook in Integrations/);
  await assert.rejects(
    publishPost(post, target, { fetch: failWith({ code: 200, message: "(#200) Requires pages_manage_posts permission" }, 403) }),
    /permission[\s\S]*pages_manage_posts[\s\S]*role on the app/,
  );
  await assert.rejects(publishPost(post, target, { fetch: failWith({ code: 4, message: "Application request limit reached" }) }), /limit/);
  await assert.rejects(publishPost(post, target, { fetch: failWith({ code: 100, message: "Invalid parameter", error_user_msg: "The link can't be shared." }) }), /Facebook said: The link can't be shared\./);
});

// ---- LinkedIn ----

const LI = "https://api.linkedin.com";

test("linkedin: a post on your own profile, with the right version headers and escaped text", async () => {
  const li = fake({ [`POST ${LI}/rest/posts`]: () => new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:123" } }) });
  const post = parsePost({ network: "linkedin", text: "We're open (late) #Christmas" }, NOW);
  const result = await publishPost(post, { network: "linkedin", token: "li-token", personUrn: "urn:li:person:abc" }, { fetch: li.fetch, linkedInVersion: "202606" });
  assert.deepEqual(result, { id: "urn:li:share:123", url: "https://www.linkedin.com/feed/update/urn:li:share:123/" });
  const call = li.calls[0];
  assert.equal(call.headers.authorization, "Bearer li-token");
  assert.equal(call.headers["linkedin-version"], "202606");
  assert.equal(call.headers["x-restli-protocol-version"], "2.0.0");
  assert.deepEqual(JSON.parse(String(call.body)), {
    author: "urn:li:person:abc",
    commentary: "We're open \\(late\\) {hashtag|\\#|Christmas}",
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  });
});

test("linkedin: a link becomes a link preview; a photo is uploaded to LinkedIn first", async () => {
  const li = fake({
    [`POST ${LI}/rest/posts`]: () => new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:9" } }),
    [`POST ${LI}/rest/images?action=initializeUpload`]: () => json({ value: { uploadUrl: "https://www.linkedin.com/dms-uploads/xyz", image: "urn:li:image:42" } }),
    ["PUT https://www.linkedin.com/dms-uploads/xyz"]: () => new Response(null, { status: 201 }),
  });
  const target = { network: "linkedin" as const, token: "li-token", personUrn: "urn:li:person:abc" };
  await publishPost(parsePost({ network: "linkedin", text: "Read this", link: "https://bakery.test/blog", link_title: "Our story" }, NOW), target, { fetch: li.fetch });
  assert.deepEqual(JSON.parse(String(li.calls[0].body)).content, { article: { source: "https://bakery.test/blog", title: "Our story" } });

  const downloads: string[] = [];
  const photo = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
  await publishPost(parsePost({ network: "linkedin", text: "Fresh bread", photo_url: "https://bakery.test/a.jpg", link: "https://bakery.test" }, NOW), target, {
    fetch: li.fetch,
    download: async (url) => {
      downloads.push(url);
      return { type: "image/jpeg", body: photo };
    },
  });
  assert.deepEqual(downloads, ["https://bakery.test/a.jpg"]);
  assert.deepEqual(JSON.parse(String(li.calls[1].body)), { initializeUploadRequest: { owner: "urn:li:person:abc" } });
  assert.equal(li.calls[2].method, "PUT");
  assert.deepEqual(li.calls[2].body, photo);
  const body = JSON.parse(String(li.calls[3].body));
  assert.deepEqual(body.content, { media: { id: "urn:li:image:42" } });
  assert.equal(body.commentary, "Fresh bread\n\nhttps://bakery.test/", "with a photo, the link goes in the text");

  await assert.rejects(
    publishPost(parsePost({ network: "linkedin", text: "x", photo_url: "https://bakery.test/page.html" }, NOW), target, { fetch: li.fetch, download: async () => ({ type: "text/html", body: new Uint8Array(10) }) }),
    /isn't a JPG, PNG or GIF/,
  );
});

test("linkedin: posting as a company page the person runs", async () => {
  const li = fake({
    [`GET ${LI}/rest/organizationAcls?q=roleAssignee`]: () => json({ elements: [{ organization: "urn:li:organization:77", role: "ADMINISTRATOR", state: "APPROVED" }] }),
    [`GET ${LI}/rest/organizations/77`]: () => json({ id: 77, localizedName: "Acme Ltd" }),
    [`POST ${LI}/rest/posts`]: () => new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:5" } }),
  });
  const target = { network: "linkedin" as const, token: "li-token", personUrn: "urn:li:person:abc" };
  assert.deepEqual(await createLinkedInApi("li-token", { fetch: li.fetch }).organizations(), [{ id: "77", name: "Acme Ltd" }]);
  await publishPost(parsePost({ network: "linkedin", text: "Hiring", company: "acme ltd" }, NOW), target, { fetch: li.fetch });
  assert.equal(JSON.parse(String(li.calls.at(-1)!.body)).author, "urn:li:organization:77");
  await assert.rejects(publishPost(parsePost({ network: "linkedin", text: "Hiring", company: "Other Co" }, NOW), target, { fetch: li.fetch }), /isn't a company page this LinkedIn account runs\. It runs: Acme Ltd/);
});

test("linkedin: its errors become plain next steps", async () => {
  const target = { network: "linkedin" as const, token: "t", personUrn: "urn:li:person:abc" };
  const post = parsePost({ network: "linkedin", text: "Hi" }, NOW);
  const failWith = (status: number, data: Record<string, unknown>) => fake({ [`POST ${LI}/rest/posts`]: () => json(data, status) }).fetch;
  await assert.rejects(publishPost(post, target, { fetch: failWith(401, { message: "Invalid access token" }) }), /LinkedIn sign-ins last 60 days\. Reconnect LinkedIn in Integrations/);
  await assert.rejects(publishPost(post, target, { fetch: failWith(426, { code: "NONEXISTENT_VERSION", message: "Requested version 202001 is not active" }), linkedInVersion: "202001" }), /LINKEDIN_API_VERSION/);
  await assert.rejects(publishPost(post, target, { fetch: failWith(422, { message: "Content is a duplicate of urn:li:share:1" }) }), /same as a recent post/);
  await assert.rejects(publishPost(post, target, { fetch: failWith(403, { message: "Not enough permissions to access: partnerApiPostsExternal.CREATE" }) }), /Share on LinkedIn/);
});

test("linkedin: who signed in", async () => {
  const li = fake({ [`GET ${LI}/v2/userinfo`]: () => json({ sub: "abc", name: "Jane Doe" }) });
  assert.deepEqual(await createLinkedInApi("li-token", { fetch: li.fetch }).me(), { personUrn: "urn:li:person:abc", name: "Jane Doe" });
});
