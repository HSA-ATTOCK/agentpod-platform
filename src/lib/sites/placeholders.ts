/**
 * Placeholders the Website Builder leaves in a site, filled in when the site is served:
 * - "/__baba_base__": the Next.js basePath. A preview lives under /p/<slug> on the AWS preview address
 *   (or /preview/<slug> on Baba's own address when AWS isn't set up), a live site at the root of its
 *   own address, so the same build works everywhere.
 * - "__BABA_FORM_ENDPOINT__": where forms post (Baba's form endpoint for this site).
 * No "server-only" import: unit tests use this file directly.
 */

export const BASE_PATH_TOKEN = "/__baba_base__";
export const FORM_ENDPOINT_TOKEN = "__BABA_FORM_ENDPOINT__";

// Files that can contain the placeholders (Next.js puts the base path in HTML, JS, CSS and its .txt route data)
const TEXT_TYPES = new Set(["html", "htm", "css", "js", "mjs", "json", "txt", "xml", "svg", "webmanifest"]);

export const hasPlaceholders = (path: string) => TEXT_TYPES.has(path.split(".").pop()?.toLowerCase() ?? "");

/** The same check by content type (the preview route knows the type of the file it found). */
export const isTextType = (type: string) => /^(text\/|application\/(json|xml|manifest\+json)|image\/svg\+xml)/.test(type);

export function fillPlaceholders(text: string, { basePath, formEndpoint }: { basePath: string; formEndpoint: string }) {
  let out = text;
  // A link to the home page is written as href="/__baba_base__"; with an empty base path it must stay "/", not ""
  // (only in HTML attributes: in scripts, "" is the right value for "no base path")
  if (basePath === "") out = out.replace(/(<[^<>]*\s(?:href|src|action)=)(["'])\/__baba_base__(?=[?#"'])/gi, "$1$2/");
  return out.split(BASE_PATH_TOKEN).join(basePath).split(FORM_ENDPOINT_TOKEN).join(formEndpoint);
}

/**
 * A Next.js (or Expo web) export built without the placeholder base path loads its scripts from "/_next/..."
 * (or "/_expo/..."),
 * which on a preview address points at Baba itself, so the site would show unstyled and broken.
 */
export function missingBasePath(indexHtml: string) {
  return /(?:src|href)=["']\/_(?:next|expo)\//.test(indexHtml) && !indexHtml.includes(BASE_PATH_TOKEN);
}

const PREVIEW_BANNER =
  '<div role="note" style="position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#111827;color:#fff;font:13px/1.4 system-ui,sans-serif;padding:6px 12px;text-align:center">Website preview made with Baba. Never enter your Baba password or payment details on this page.</div>';

/**
 * A preview page: placeholders filled, a visible "preview" banner (so a page imitating a sign-in screen
 * is easy to spot), and a <base> so relative links resolve inside the site (the home page has no trailing slash).
 */
export function previewHtml(html: string, opts: { basePath: string; formEndpoint: string }) {
  const filled = fillPlaceholders(html, opts);
  const withBanner = /<\/body>/i.test(filled) ? filled.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${PREVIEW_BANNER}</body>`) : `${filled}${PREVIEW_BANNER}`;
  const base = `<base href="${opts.basePath}/">`;
  return /<head[^>]*>/i.test(withBanner) ? withBanner.replace(/<head[^>]*>/i, (m) => `${m}${base}`) : `${base}${withBanner}`;
}
