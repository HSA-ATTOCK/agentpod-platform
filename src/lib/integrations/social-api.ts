/**
 * Posting to social media: Facebook Pages, the Instagram business accounts linked to them, and
 * LinkedIn (the person's own profile, or a company page they run). Each workspace connects its own
 * Meta and LinkedIn apps (Integrations). Keys never reach Claude. Every post is public, so it waits
 * for the person's approval first (SOCIAL_NEEDS_APPROVAL), and a post is checked against each
 * network's rules before anything is sent. No database or server code here, so it can be tested
 * against fake services.
 *
 * APIs used:
 *   Facebook Graph API   GET  /me/accounts (Pages, their keys and linked Instagram accounts)
 *                        POST /oauth/access_token (long-lived sign-in), /{page}/feed, /{page}/photos
 *   Instagram (Graph)    POST /{ig-user}/media, GET /{container}?fields=status_code, POST /{ig-user}/media_publish
 *   LinkedIn             GET  /v2/userinfo, /rest/organizationAcls, /rest/organizations/{id}
 *                        POST /rest/images?action=initializeUpload (then PUT the photo), /rest/posts
 */

export const META_GRAPH = "https://graph.facebook.com/v24.0";
const LINKEDIN = "https://api.linkedin.com";
/** LinkedIn's API version (YYYYMM). Each is accepted for about a year; set LINKEDIN_API_VERSION to move on. */
export const LINKEDIN_DEFAULT_VERSION = "202606";

export const SOCIAL_TOOL_NAMES = new Set(["social_accounts", "social_post", "social_scheduled_posts", "social_cancel_post"]);
/** Posting (now or later) is public. Cancelling a scheduled post or reading needs no approval. */
export const SOCIAL_NEEDS_APPROVAL = new Set(["social_post"]);
export const SOCIAL_LABELS: Record<string, string> = {
  social_accounts: "Listing your social media accounts",
  social_post: "Posting on social media",
  social_scheduled_posts: "Reading your scheduled posts",
  social_cancel_post: "Cancelling a scheduled post",
};

/** A problem Claude can act on (shown as the tool's answer). */
export class SocialError extends Error {}

export type Network = "facebook" | "instagram" | "linkedin";
export const NETWORK_NAMES: Record<Network, string> = { facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn" };
export type SocialPost = {
  network: Network;
  /** Facebook Page name, Instagram username or LinkedIn name; the default when left out. */
  account: string | undefined;
  /** LinkedIn only: post as this company page (name or id). */
  company: string | undefined;
  text: string;
  link: string | undefined;
  linkTitle: string | undefined;
  photoUrl: string | undefined;
  /** When to publish (ISO, UTC), or null for straight away. */
  publishAt: string | null;
};

type Input = Record<string, unknown>;
type Download = (url: string) => Promise<{ type: string; body: Uint8Array }>;
export type SocialDeps = { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; download?: Download; linkedInVersion?: string };

const LIMITS: Record<Network, number> = { facebook: 63_206, instagram: 2_200, linkedin: 3_000 };
const MAX_HASHTAGS = 30;
const MAX_AHEAD_MS = 180 * 86_400_000;
/** A scheduled time must be at least this far ahead (else post straight away). */
const MIN_AHEAD_MS = 2 * 60_000;
const WHEN = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const count = (n: number) => n.toLocaleString("en-US");
const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

function str(input: Input, key: string) {
  const value = input[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function webUrl(input: Input, key: string, httpsOnly: boolean, what: string) {
  const raw = str(input, key);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if ((url.protocol === "https:" || (!httpsOnly && url.protocol === "http:")) && url.hostname.includes(".") && !url.username && !url.password) return url.toString();
  } catch {
    // the message below
  }
  throw new SocialError(`${key} must be a full ${httpsOnly ? "https://" : "https:// (or http://)"} link${what}.`);
}

/** "2026-12-20T09:00:00+01:00" → "2026-12-20 09:00 (UTC+01:00)", as the person wrote it. */
export function whenText(raw: string) {
  const m = WHEN.exec(raw);
  if (!m) return raw;
  const zone = m[3] === "Z" || m[3] === "+00:00" || m[3] === "-00:00" ? "UTC" : `UTC${m[3]}`;
  return `${m[1]} ${m[2]} (${zone})`;
}

/**
 * The tool's input → a checked post. Throws a SocialError before anything is sent.
 * `lateByMs`: when the post runs after approval, a scheduled time that has just passed posts
 * straight away, and one older than this is refused (the person approved a different moment).
 */
export function parsePost(input: Input, now: Date, options: { lateByMs?: number } = {}): SocialPost {
  const raw = str(input, "network")?.toLowerCase() ?? "";
  if (raw !== "facebook" && raw !== "instagram" && raw !== "linkedin") throw new SocialError("network must be facebook, instagram or linkedin.");
  const network: Network = raw;
  const name = NETWORK_NAMES[network];
  const company = str(input, "company");
  if (company && network !== "linkedin") throw new SocialError("company is only for LinkedIn (posting as a company page).");
  const text = str(input, "text");
  if (!text) throw new SocialError("Give `text`: the words of the post.");
  const photoUrl = webUrl(input, "photo_url", true, " to a public JPG or PNG image");
  if (network === "instagram" && !photoUrl) throw new SocialError("Instagram needs a photo: give photo_url, a public https:// link to a JPG image.");
  if (text.length > LIMITS[network]) throw new SocialError(`The post is ${count(text.length)} characters; ${name} allows ${count(LIMITS[network])} characters at most.`);
  if (network === "instagram" && (text.match(/#[^\s#]+/g) ?? []).length > MAX_HASHTAGS) throw new SocialError("Instagram allows 30 hashtags at most in a post.");
  const link = webUrl(input, "link", false, "");
  const linkTitle = str(input, "link_title");

  let publishAt: string | null = null;
  const when = str(input, "publish_at");
  if (when) {
    const ms = WHEN.test(when) ? Date.parse(when) : NaN;
    if (Number.isNaN(ms)) throw new SocialError("publish_at must be a date and time with its UTC offset, like 2026-12-20T09:00:00+00:00 (Z for UTC). Leave it out to post straight away.");
    if (ms > now.getTime() + MAX_AHEAD_MS) throw new SocialError("Posts can be scheduled up to 180 days ahead.");
    if (options.lateByMs !== undefined && ms <= now.getTime() + MIN_AHEAD_MS) {
      if (ms < now.getTime() - options.lateByMs) throw new SocialError(`The time approved for this post (${whenText(when)}) has passed. Ask the user for a new time.`);
      publishAt = null;
    } else {
      if (ms <= now.getTime() + MIN_AHEAD_MS) throw new SocialError("publish_at must be in the future (at least a few minutes from now). Leave it out to post straight away.");
      publishAt = new Date(ms).toISOString();
    }
  }
  return { network, account: str(input, "account"), company, text, link, linkTitle, photoUrl, publishAt };
}

/** What will be posted, where and when, for the approval card: what's approved is exactly what's sent. */
export function socialApprovalSummary(name: string, input: Input, now = new Date()) {
  if (name !== "social_post") return JSON.stringify(input, null, 1);
  let post: SocialPost;
  try {
    post = parsePost(input, now);
  } catch (error) {
    return `Post on social media\nThis can't be sent as it is: ${error instanceof Error ? error.message : String(error)}\n\n${JSON.stringify(input, null, 1)}`;
  }
  const network = NETWORK_NAMES[post.network];
  const head = post.publishAt ? `Schedule a post on ${network} for ${whenText(str(input, "publish_at")!)}` : `Post on ${network} now`;
  const where =
    post.network === "facebook"
      ? `Page: ${post.account ?? "the default Page"}`
      : post.network === "instagram"
        ? `Account: ${post.account ?? "the default account"}`
        : post.company
          ? `As: the company page ${post.company} (through ${post.account ?? "your LinkedIn account"})`
          : `As: ${post.account ?? "you"} (your own profile)`;
  const extras = [
    post.link ? `Link: ${post.link}${post.linkTitle && post.network === "linkedin" ? ` ("${post.linkTitle}")` : ""}` : "",
    post.photoUrl ? `Photo: ${post.photoUrl}` : "",
  ].filter(Boolean);
  return `${head}\n${where}\n(Public: anyone can see it.)\n\n${post.text}${extras.length ? `\n\n${extras.join("\n")}` : ""}`;
}

// ---- LinkedIn text ----

const RESERVED = /[\\|{}@[\]()<>#*_~]/g;
const escapeLittle = (text: string) => text.replace(RESERVED, (c) => `\\${c}`);

/**
 * LinkedIn reads post text in its "little text" format, where ( ) [ ] { } < > @ # * _ ~ | and \
 * have meanings: they are escaped so they show as typed, and #words stay hashtags.
 */
export function linkedInText(text: string) {
  let out = "";
  let last = 0;
  const tags = /#([A-Za-z0-9_À-ɏ]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tags.exec(text))) {
    out += `${escapeLittle(text.slice(last, m.index))}{hashtag|\\#|${escapeLittle(m[1])}}`;
    last = m.index + m[0].length;
  }
  return out + escapeLittle(text.slice(last));
}

// ---- Facebook and Instagram ----

type GraphError = { error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string } };

function metaError(status: number, data: GraphError | null, service: "Facebook" | "Instagram") {
  const e = data?.error ?? {};
  const message = e.message ?? "";
  if (e.code === 190 || status === 401) return new SocialError(`${service} didn't accept the sign-in (it may have been changed or removed). Reconnect Facebook in Integrations.`);
  if (e.code === 10 || (e.code !== undefined && e.code >= 200 && e.code < 300) || /permission/i.test(message)) {
    return new SocialError(
      `${service} refused: the connection is missing a permission (${oneLine(message, 200)}). Reconnect Facebook in Integrations and allow everything it asks for. While the workspace's Facebook app is in Development mode, only people with a role on the app can use it.`,
    );
  }
  if (e.code === 4 || e.code === 17 || e.code === 32 || e.code === 613 || status === 429) return new SocialError(`${service}'s request limit was reached. Wait a few minutes and try again.`);
  const said = oneLine(e.error_user_msg || message || `error ${status}`, 300);
  return new SocialError(`${service} said: ${said}${/[.!?]$/.test(said) ? "" : "."}`);
}

export function createMetaApi(deps: SocialDeps = {}) {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function graph<T>(path: string, token: string | null, form?: Record<string, string>, service: "Facebook" | "Instagram" = "Facebook"): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(`${META_GRAPH}${path}`, {
        method: form ? "POST" : "GET",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
        body: form ? new URLSearchParams(form).toString() : undefined,
      });
    } catch {
      throw new SocialError(`Couldn't reach ${service}. Try again in a moment.`);
    }
    const data = (await response.json().catch(() => null)) as (T & GraphError) | null;
    if (!response.ok || !data || data.error) throw metaError(response.status, data, service);
    return data;
  }

  return {
    /** A sign-in from the browser lasts about an hour; this one lasts about 60 days (and the Page keys made from it don't expire). */
    async exchangeLongLived(client: { id: string; secret: string }, shortToken: string) {
      const data = await graph<{ access_token?: string }>("/oauth/access_token", null, {
        grant_type: "fb_exchange_token",
        client_id: client.id,
        client_secret: client.secret,
        fb_exchange_token: shortToken,
      });
      if (!data.access_token) throw new SocialError("Facebook didn't return a sign-in. Please try again.");
      return data.access_token;
    },

    /** The Pages this login manages, each with its own key and linked Instagram account. */
    async pages(userToken: string) {
      const params = new URLSearchParams({ fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100" });
      const data = await graph<{ data?: { id?: string; name?: string; access_token?: string; instagram_business_account?: { id?: string; username?: string } }[] }>(
        `/me/accounts?${params}`,
        userToken,
      );
      return (data.data ?? [])
        .filter((p) => p.id && p.access_token)
        .map((p) => ({
          id: p.id!,
          name: p.name ?? `Page ${p.id}`,
          token: p.access_token!,
          instagram: p.instagram_business_account?.id ? { id: p.instagram_business_account.id, username: p.instagram_business_account.username ?? "" } : null,
        }));
    },

    async postFacebook(pageId: string, token: string, post: SocialPost) {
      if (post.photoUrl) {
        const data = await graph<{ id?: string; post_id?: string }>(`/${pageId}/photos`, token, {
          url: post.photoUrl,
          caption: post.link ? `${post.text}\n\n${post.link}` : post.text,
        });
        const id = data.post_id ?? data.id ?? "";
        return { id, url: `https://www.facebook.com/${id}` };
      }
      const data = await graph<{ id?: string }>(`/${pageId}/feed`, token, { message: post.text, ...(post.link ? { link: post.link } : {}) });
      const id = data.id ?? "";
      return { id, url: `https://www.facebook.com/${id}` };
    },

    async postInstagram(igUserId: string, token: string, post: SocialPost) {
      const caption = post.link ? `${post.text}\n\n${post.link}` : post.text;
      const container = await graph<{ id?: string }>(`/${igUserId}/media`, token, { image_url: post.photoUrl ?? "", caption }, "Instagram");
      if (!container.id) throw new SocialError("Instagram didn't accept the photo. Please try again.");
      // Instagram downloads the photo first; publishing before it's ready fails
      let ready = false;
      for (let attempt = 0; attempt < 10 && !ready; attempt++) {
        const status = await graph<{ status_code?: string }>(`/${container.id}?fields=status_code`, token, undefined, "Instagram");
        if (status.status_code === "FINISHED") ready = true;
        else if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
          throw new SocialError(
            "Instagram couldn't use the photo. It must be a public https link to a JPG image (up to 8 MB, between 4:5 portrait and 1.91:1 landscape). Nothing was posted.",
          );
        } else await sleep(3000);
      }
      if (!ready) throw new SocialError("Instagram is still getting the photo ready. Nothing was posted; try again in a minute.");
      const media = await graph<{ id?: string }>(`/${igUserId}/media_publish`, token, { creation_id: container.id }, "Instagram");
      const id = media.id ?? "";
      const link = await graph<{ permalink?: string }>(`/${id}?fields=permalink`, token, undefined, "Instagram").catch(() => ({ permalink: undefined }));
      return { id, url: link.permalink ?? "https://www.instagram.com/" };
    },
  };
}

// ---- LinkedIn ----

export function createLinkedInApi(token: string, deps: SocialDeps = {}) {
  const doFetch = deps.fetch ?? fetch;
  const version = deps.linkedInVersion ?? LINKEDIN_DEFAULT_VERSION;

  async function linkedIn(path: string, init: { method?: string; json?: unknown } = {}, about: { organizations?: boolean } = {}) {
    let response: Response;
    try {
      response = await doFetch(`${LINKEDIN}${path}`, {
        method: init.method ?? "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "LinkedIn-Version": version,
          "X-Restli-Protocol-Version": "2.0.0",
          ...(init.json ? { "Content-Type": "application/json" } : {}),
        },
        body: init.json ? JSON.stringify(init.json) : undefined,
      });
    } catch {
      throw new SocialError("Couldn't reach LinkedIn. Try again in a moment.");
    }
    if (response.ok) return response;
    const data = (await response.json().catch(() => null)) as { message?: string; code?: string } | null;
    const message = data?.message ?? "";
    if (response.status === 401) throw new SocialError("LinkedIn didn't accept the sign-in: LinkedIn sign-ins last 60 days. Reconnect LinkedIn in Integrations.");
    if (response.status === 426 || data?.code === "NONEXISTENT_VERSION" || /NONEXISTENT_VERSION|version .* (is not active|not found)/i.test(message)) {
      throw new SocialError(
        `LinkedIn no longer accepts API version ${version}. Set LINKEDIN_API_VERSION on Baba's server to a recent month (YYYYMM, from LinkedIn's API versioning page) and restart it.`,
      );
    }
    if (response.status === 422 && /duplicate/i.test(message)) throw new SocialError("LinkedIn refused it because it's the same as a recent post. Change the text a little.");
    if (response.status === 403 && about.organizations) {
      throw new SocialError('Posting as a company page needs LinkedIn connected with company pages. Call request_connection with service "linkedin" and access ["pages"], then stop and wait.');
    }
    if (response.status === 403) {
      throw new SocialError(
        'LinkedIn refused: this connection isn\'t allowed to post here. For your own profile, the workspace\'s LinkedIn app needs the "Share on LinkedIn" product; for a company page it needs the Community Management API, and you must be an admin of the page.',
      );
    }
    if (response.status === 429) throw new SocialError("LinkedIn's request limit was reached. Wait a while and try again.");
    throw new SocialError(`LinkedIn said: ${oneLine(message || `error ${response.status}`, 300)}`);
  }

  async function uploadPhoto(owner: string, photoUrl: string) {
    if (!deps.download) throw new SocialError("Photos can't be fetched here. Post without a photo.");
    let photo: { type: string; body: Uint8Array };
    try {
      photo = await deps.download(photoUrl);
    } catch (error) {
      throw new SocialError(`Couldn't download the photo from ${photoUrl}: ${error instanceof Error ? error.message : "no answer"}`);
    }
    const type = photo.type.split(";")[0].trim();
    if (!/^image\/(jpeg|png|gif)$/.test(type)) throw new SocialError(`${photoUrl} isn't a JPG, PNG or GIF image.`);
    const init = (await (await linkedIn("/rest/images?action=initializeUpload", { method: "POST", json: { initializeUploadRequest: { owner } } })).json()) as {
      value?: { uploadUrl?: string; image?: string };
    };
    const uploadUrl = init.value?.uploadUrl ?? "";
    const image = init.value?.image ?? "";
    // The upload address carries the sign-in, so it must be LinkedIn's own
    let host = "";
    try {
      host = new URL(uploadUrl).hostname;
    } catch {
      // checked below
    }
    if (!image || !uploadUrl.startsWith("https://") || !(host === "linkedin.com" || host.endsWith(".linkedin.com"))) throw new SocialError("LinkedIn didn't give a place to upload the photo. Try again.");
    let put: Response;
    try {
      put = await doFetch(uploadUrl, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": type }, body: photo.body as BodyInit });
    } catch {
      throw new SocialError("Couldn't upload the photo to LinkedIn. Try again in a moment.");
    }
    if (!put.ok) throw new SocialError(`LinkedIn didn't accept the photo (error ${put.status}).`);
    return image;
  }

  return {
    /** Who signed in: their member id (for posting as themselves) and name. */
    async me() {
      const data = (await (await linkedIn("/v2/userinfo")).json()) as { sub?: string; name?: string };
      if (!data.sub) throw new SocialError("LinkedIn didn't say who signed in.");
      return { personUrn: `urn:li:person:${data.sub}`, name: data.name ?? "LinkedIn member" };
    },

    /** Company pages this person is an admin of (needs the company-pages permission). */
    async organizations() {
      const acls = (await (await linkedIn("/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=50", {}, { organizations: true })).json()) as {
        elements?: { organization?: string }[];
      };
      const ids = [...new Set((acls.elements ?? []).map((e) => e.organization?.split(":").pop() ?? "").filter((id) => /^\d+$/.test(id)))].slice(0, 20);
      return Promise.all(
        ids.map(async (id) => {
          const org = (await (await linkedIn(`/rest/organizations/${id}`, {}, { organizations: true })).json()) as { localizedName?: string };
          return { id, name: org.localizedName ?? `Company ${id}` };
        }),
      );
    },

    async post(author: string, post: SocialPost) {
      const withLink = post.photoUrl && post.link ? `${post.text}\n\n${post.link}` : post.text;
      let content: Record<string, unknown> | undefined;
      if (post.photoUrl) content = { media: { id: await uploadPhoto(author, post.photoUrl) } };
      else if (post.link) content = { article: { source: post.link, title: post.linkTitle ?? new URL(post.link).hostname } };
      const response = await linkedIn("/rest/posts", {
        method: "POST",
        json: {
          author,
          commentary: linkedInText(withLink),
          visibility: "PUBLIC",
          distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
          lifecycleState: "PUBLISHED",
          isReshareDisabledByAuthor: false,
          ...(content ? { content } : {}),
        },
      });
      const id = response.headers.get("x-restli-id") ?? "";
      return { id, url: id ? `https://www.linkedin.com/feed/update/${id}/` : "https://www.linkedin.com/feed/" };
    },
  };
}

// ---- Publishing ----

export type SocialTarget =
  | { network: "facebook"; pageId: string; token: string }
  | { network: "instagram"; igUserId: string; token: string }
  | { network: "linkedin"; token: string; personUrn: string };

/** Sends a checked post to the account it was resolved to. */
export async function publishPost(post: SocialPost, target: SocialTarget, deps: SocialDeps = {}): Promise<{ id: string; url: string }> {
  if (target.network === "facebook") return createMetaApi(deps).postFacebook(target.pageId, target.token, post);
  if (target.network === "instagram") return createMetaApi(deps).postInstagram(target.igUserId, target.token, post);
  const linkedIn = createLinkedInApi(target.token, deps);
  let author = target.personUrn;
  if (post.company) {
    const wanted = post.company.toLowerCase();
    const pages = await linkedIn.organizations();
    const page = pages.find((p) => p.id === post.company || p.name.toLowerCase() === wanted);
    if (!page) throw new SocialError(`"${post.company}" isn't a company page this LinkedIn account runs. It runs: ${pages.map((p) => p.name).join(", ") || "none"}.`);
    author = `urn:li:organization:${page.id}`;
  }
  return linkedIn.post(author, post);
}
