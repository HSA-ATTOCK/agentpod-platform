/**
 * Placeholders the Website Builder leaves in a site, filled in when the site is served:
 * - "/__baba_base__": the Next.js basePath. A preview lives under /p/<slug> on the AWS preview address
 *   (or /preview/<slug> on Baba's own address when AWS isn't set up), a live site at the root of its
 *   own address, so the same build works everywhere.
 * - "__BABA_FORM_ENDPOINT__": where forms post (Baba's form endpoint for this site).
 * - "https://__baba_site__": the site's own full address (sitemap, canonical and share links), so a
 *   site never points at a made-up domain: the preview link, the live address or the user's domain.
 * - "__BABA_BOOKING_URL__": the site's online booking page on Baba's address (/book/<slug>), worked out from
 *   the form address, so "Book" buttons work on the preview, the live site, Vercel and Cloudflare alike.
 * No "server-only" import: unit tests use this file directly.
 */

import { visitUrlFor, withVisitCounter } from "./visits-core";

export const BASE_PATH_TOKEN = "/__baba_base__";
export const FORM_ENDPOINT_TOKEN = "__BABA_FORM_ENDPOINT__";
export const SITE_URL_TOKEN = "https://__baba_site__";
/** Where "Book" buttons link: the site's online booking page on Baba's address (/book/<slug>). */
export const BOOKING_URL_TOKEN = "__BABA_BOOKING_URL__";

// Files that can contain the placeholders (Next.js puts the base path in HTML, JS, CSS and its .txt route data)
const TEXT_TYPES = new Set(["html", "htm", "css", "js", "mjs", "json", "txt", "xml", "svg", "webmanifest"]);

export const hasPlaceholders = (path: string) => TEXT_TYPES.has(path.split(".").pop()?.toLowerCase() ?? "");

/** The same check by content type (the preview route knows the type of the file it found). */
export const isTextType = (type: string) => /^(text\/|application\/(json|xml|manifest\+json)|image\/svg\+xml)/.test(type);

export type PlaceholderValues = {
  basePath: string;
  formEndpoint: string;
  /** The site's full address without a trailing slash, e.g. https://d123.cloudfront.net/p/abc */
  siteUrl?: string;
};

/** The plain text replacement (for anything that isn't Next.js page data). */
function fillText(text: string, { basePath, formEndpoint, siteUrl }: PlaceholderValues) {
  let out = text;
  if (siteUrl) {
    const site = siteUrl.replace(/\/+$/, "");
    // Next.js writes share-image addresses as metadataBase + basePath: "https://__baba_site__/__baba_base__/...".
    // siteUrl already includes the base path (a preview's address ends in /p/<slug>), so this pair becomes
    // just siteUrl. Done first: replacing the two parts one by one would put the base path in twice.
    out = out.split(SITE_URL_TOKEN + BASE_PATH_TOKEN).join(site);
    // Then the address on its own, so it isn't touched by the base path replacement below
    out = out.split(SITE_URL_TOKEN).join(site);
  }
  // A link to the home page is written as href="/__baba_base__"; with an empty base path it must stay "/", not ""
  // (only in HTML attributes: in scripts, "" is the right value for "no base path")
  if (basePath === "") out = out.replace(/(<[^<>]*\s(?:href|src|action)=)(["'])\/__baba_base__(?=[?#"'])/gi, "$1$2/");
  out = out.split(BASE_PATH_TOKEN).join(basePath).split(FORM_ENDPOINT_TOKEN).join(formEndpoint).split(BOOKING_URL_TOKEN).join(bookingUrlFor(formEndpoint));
  return withOwnFormEndpoint(out, formEndpoint);
}

/**
 * A site whose forms were written with this site's form address in full (an agent copied the address
 * of the moment, e.g. "https://<an old Baba address>/api/forms/<slug>") or without the host
 * ("/api/forms/<slug>", which posts to the wrong place on a preview): pointed at the real address, so the
 * forms keep working when Baba's address changes. Only this site's own slug; anything else is left as it
 * is (and the live check reports it).
 */
function withOwnFormEndpoint(text: string, formEndpoint: string) {
  const slug = /\/api\/forms\/([a-z0-9]+)$/.exec(formEndpoint)?.[1];
  if (!slug || !text.includes(`/api/forms/${slug}`)) return text;
  return text.replace(new RegExp(`(?:https?://[a-z0-9.-]+(?::\\d+)?)?/api/forms/${slug}(?![a-z0-9])`, "gi"), formEndpoint);
}

/** "/api/forms/<slug>" (or the full address) → "/book/<slug>" on the same address. */
export function bookingUrlFor(formEndpoint: string) {
  return formEndpoint.replace(/\/api\/forms\/([a-z0-9]+)$/, "/book/$1");
}

/**
 * Fills the placeholders in a site's file. Next.js page data (in .txt files, and inside each page's
 * HTML) needs care: long texts in it are written as "5:T4ef,<text>", where 4ef is the text's exact
 * length in bytes. Swapping "/__baba_base__" for the real (longer) address without changing that
 * number made React read past the end ("Connection closed", React error #412), so the page showed
 * for a moment and then turned into "This page couldn't load". Those lengths are now recalculated.
 */
export function fillPlaceholders(text: string, opts: PlaceholderValues) {
  if (text.includes("self.__next_f.push([1,")) return fillNextHtml(text, opts);
  if (FLIGHT_START.test(text)) return fillFlightData(text, opts);
  return fillText(text, opts);
}

/**
 * A site's file ready to publish: placeholders filled, and on pages (.html) Baba's visitor counter
 * (visits-core.ts: a tiny image, no cookies), so the website's page in Baba can show its visitors.
 */
export function fillPage(path: string, text: string, opts: PlaceholderValues) {
  const filled = fillPlaceholders(text, opts);
  return /\.html?$/i.test(path) ? withVisitCounter(filled, visitUrlFor(opts.formEndpoint), opts.basePath) : filled;
}

// ---- Next.js page data (React Server Components "flight" rows) ----

/** A flight file starts with a row id: "1:..." (robots.txt, CSS, JS and XML never do). */
const FLIGHT_START = /^[0-9a-f]{1,10}:/;
/** A row: its id, then either a length-prefixed row (tag + hex byte length + ",") or a normal one ending at "\n". */
const ROW = /([0-9a-f]{1,10}):(?:([TAOoUSsLlGgMmVb])([0-9a-f]{1,12}),)?/y;

const encoder = new TextEncoder();
const utf8Length = (s: string) => encoder.encode(s).length;

/** Where a run of `bytes` UTF-8 bytes starting at `start` ends in the string, or -1 if it doesn't fit. */
function afterUtf8Bytes(s: string, start: number, bytes: number) {
  let i = start;
  let n = 0;
  while (n < bytes && i < s.length) {
    const c = s.charCodeAt(i);
    if (c < 0x80) (n += 1), (i += 1);
    else if (c < 0x800) (n += 2), (i += 1);
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) (n += 4), (i += 2);
    else (n += 3), (i += 1);
  }
  return n === bytes ? i : -1;
}

/** Fills placeholders row by row, recalculating the byte length of every text ("T") row. */
export function fillFlightData(data: string, opts: PlaceholderValues) {
  let out = "";
  let pos = 0;
  while (pos < data.length) {
    ROW.lastIndex = pos;
    const row = ROW.exec(data);
    // Not page data after all (or something new): the plain replacement, as before
    if (!row) return out + fillText(data.slice(pos), opts);
    const [head, id, tag, hexLength] = row;
    if (tag) {
      const start = pos + head.length;
      const end = afterUtf8Bytes(data, start, parseInt(hexLength, 16));
      if (end < 0) return out + fillText(data.slice(pos), opts);
      if (tag === "T") {
        const filled = fillText(data.slice(start, end), opts);
        out += `${id}:T${utf8Length(filled).toString(16)},${filled}`;
      } else {
        out += data.slice(pos, end); // binary data: left exactly as it is
      }
      pos = end;
    } else {
      const newline = data.indexOf("\n", pos);
      const end = newline < 0 ? data.length : newline + 1;
      out += fillText(data.slice(pos, end), opts);
      pos = end;
    }
  }
  return out;
}

/** The page data inside a Next.js page: <script>self.__next_f.push([1,"..."])</script>, in order. */
const FLIGHT_SCRIPT = /(<script\b[^>]*>)self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)(<\/script>)/g;

/** A JSON string that is safe inside a <script> (as Next.js writes it). */
const scriptString = (s: string) =>
  JSON.stringify(s).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * A Next.js page: the HTML around the scripts is filled as text; the page data, which can be split
 * across several scripts (a text row may even start in one and end in the next), is joined, filled
 * with the right lengths and written back as one script where the first one was.
 */
function fillNextHtml(html: string, opts: PlaceholderValues) {
  // Binary pieces ([3, ...]) are interleaved with the text ones: rare on static sites, and moving
  // text around them would break them, so such a page gets the plain replacement
  if (html.includes("self.__next_f.push([3,")) return fillText(html, opts);
  const scripts = [...html.matchAll(FLIGHT_SCRIPT)];
  let data = "";
  try {
    for (const script of scripts) data += JSON.parse(script[2]) as string;
  } catch {
    return fillText(html, opts);
  }
  const filled = fillFlightData(data, opts);
  let out = "";
  let last = 0;
  scripts.forEach((script, i) => {
    out += fillText(html.slice(last, script.index), opts);
    if (i === 0) out += `${script[1]}self.__next_f.push([1,${scriptString(filled)}])${script[3]}`;
    last = script.index! + script[0].length;
  });
  return out + fillText(html.slice(last), opts);
}

/**
 * A Next.js (or Expo web) export built without the placeholder base path loads its scripts from "/_next/..."
 * (or "/_expo/..."),
 * which on a preview address points at Baba itself, so the site would show unstyled and broken.
 */
export function missingBasePath(indexHtml: string) {
  return /(?:src|href)=["']\/_(?:next|expo)\//.test(indexHtml) && !indexHtml.includes(BASE_PATH_TOKEN);
}

/**
 * Next.js pages whose page data is missing from the site: the .txt files (index.txt, about.txt,
 * about/__next._tree.txt, ...) Next.js writes next to each page. A zip without them (December 2026: an
 * agent left them out) makes every link reload the whole page and fills the live check with 404s.
 * Returns the missing file names (the <page>.txt of each page that has neither file).
 */
export function missingPageData(pages: { path: string; html: string }[], paths: string[]) {
  const have = new Set(paths);
  const missing: string[] = [];
  for (const { path, html } of pages) {
    if (!/\.html?$/i.test(path) || !html.includes("self.__next_f.push(")) continue;
    const route = path.replace(/\.html?$/i, "");
    if (route.split("/").some((part) => /^(?:_|\+)|^(?:404|500)$/.test(part))) continue;
    const folder = route === "index" ? "" : route.replace(/\/index$/, "");
    if (!have.has(`${route}.txt`) && !have.has(`${folder ? `${folder}/` : ""}__next._tree.txt`)) missing.push(`${route}.txt`);
  }
  return missing;
}

const PREVIEW_BANNER =
  '<div role="note" style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#111827;color:#fff;font:13px/1.4 system-ui,sans-serif;padding:6px 12px;text-align:center">Website preview made with Baba. Never enter your Baba password or payment details on this page.</div>';

/**
 * A preview page: placeholders filled, a visible "preview" banner (so a page imitating a sign-in screen
 * is easy to spot), and a <base> so relative links resolve inside the site (the home page has no trailing slash).
 */
export function previewHtml(html: string, opts: PlaceholderValues) {
  const filled = fillPage("index.html", html, opts);
  const withBanner = /<\/body>/i.test(filled) ? filled.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${PREVIEW_BANNER}</body>`) : `${filled}${PREVIEW_BANNER}`;
  const base = `<base href="${opts.basePath}/">`;
  return /<head[^>]*>/i.test(withBanner) ? withBanner.replace(/<head[^>]*>/i, (m) => `${m}${base}`) : `${base}${withBanner}`;
}
