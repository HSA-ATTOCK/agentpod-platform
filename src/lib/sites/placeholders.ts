/**
 * Placeholders the Website Builder leaves in a site, filled in when the site is served:
 * - "/__baba_base__": the Next.js basePath. A preview lives at /preview/<slug>, a live site at
 *   the root of its own address, so the same build works in both places.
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
