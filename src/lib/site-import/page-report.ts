import { extractPage } from "./extract";

/**
 * What read_web_page tells Baba about one fetched address: where it ended up, its status, and its
 * text (a web page as Markdown, plain text as it is). No network here, so it can be tested.
 */

export type FetchedPage = { url: string; status: number; type: string; body: Uint8Array };

const TEXT_TYPES = /^(text\/|application\/(json|xml|ld\+json|rss\+xml|atom\+xml|javascript)|image\/svg\+xml)/;
const STATUS_WORDS: Record<number, string> = { 401: "login needed", 403: "refused", 404: "not found", 410: "gone", 429: "too many requests", 500: "server error", 502: "bad gateway", 503: "unavailable" };

export function pageReport(page: FetchedPage, requested: string, maxChars = 30_000) {
  const type = page.type.split(";")[0].trim();
  const status = `${page.status}${STATUS_WORDS[page.status] ? ` (${STATUS_WORDS[page.status]})` : page.status < 300 ? " (OK)" : ""}`;
  const head = [`Address: ${page.url}${page.url !== requested ? ` (after redirects from ${requested})` : ""}`, `Status: ${status}`];
  const cut = (text: string) => (text.length > maxChars ? `${text.slice(0, maxChars)}\n\n[Cut here: the page continues for ${text.length - maxChars} more characters.]` : text);
  const decoded = () => new TextDecoder("utf-8", { fatal: false }).decode(page.body);

  if (!page.body.byteLength) return [...head, "The page is empty."].join("\n");
  if (type === "text/html" || type === "application/xhtml+xml" || (!type && /^\s*</.test(decoded()))) {
    const p = extractPage(decoded(), page.url);
    const links = p.links.slice(0, 40);
    return [
      ...head,
      p.title ? `Title: ${p.title}` : "",
      p.description ? `Description: ${p.description}` : "",
      p.scriptHeavy ? "Note: this page builds most of its content with JavaScript, so the text below may be incomplete (website_import opens such pages in a real browser)." : "",
      "",
      cut(p.markdown.trim() || "(No readable text on the page.)"),
      links.length ? `\nLinks on the page${p.links.length > links.length ? ` (first ${links.length} of ${p.links.length})` : ""}:\n${links.map((l) => `- ${l}`).join("\n")}` : "",
    ]
      .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
      .join("\n");
  }
  if (TEXT_TYPES.test(type) || !type) return [...head, `Type: ${type || "unknown"}`, "", cut(decoded())].join("\n");
  return [...head, `Type: ${type}, ${Math.round(page.body.byteLength / 1024)} KB. read_web_page reads web pages and text; for PDFs and pictures of a website use website_import.`].join("\n");
}
