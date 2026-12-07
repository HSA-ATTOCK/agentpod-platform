import { parse, type HTMLElement } from "node-html-parser";

/**
 * Reading a web page for "import a website" (no network here, so it can be tested).
 * Turns HTML into readable Markdown plus lists of links, images, documents and contact details.
 */

export type ExtractedImage = { url: string; alt: string; logo: boolean };

export type ExtractedPage = {
  url: string;
  title: string;
  description: string;
  headings: string[];
  markdown: string;
  links: string[];
  images: ExtractedImage[];
  documents: string[];
  emails: string[];
  phones: string[];
  social: string[];
  embeds: string[];
  structuredData: string[];
  /** Little text but lots of script: the content is probably built in the browser. */
  scriptHeavy: boolean;
};

const DOC_EXT = /\.(pdf|docx?|xlsx?|pptx?|odt|rtf|txt|csv)(\?|#|$)/i;
const IMG_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp)(\?|#|$)/i;
const SKIP_PAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|mp4|mov|webm|mp3|wav|zip|rar|7z|gz|css|js|json|xml|woff2?|ttf|eot|pdf|docx?|xlsx?|pptx?|odt|rtf|txt|csv)(\?|#|$)/i;
const SOCIAL = /(^|\.)(facebook|instagram|twitter|x|linkedin|youtube|tiktok|whatsapp|threads|wa)\.(com|me)$/i;

/** An absolute http(s) address without the #fragment, or null. */
export function absoluteUrl(href: string | undefined | null, base: string): string | null {
  if (!href) return null;
  const value = href.trim();
  if (!value || /^(javascript|data|mailto|tel|sms|blob):/i.test(value)) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/** "www.example.com" and "example.com" count as the same site. */
export function sameSite(a: string, b: string) {
  const host = (u: string) => new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  try {
    return host(a) === host(b);
  } catch {
    return false;
  }
}

/** Pages worth reading: same site, not a file, not a login/cart/feed/admin page. */
export function isCrawlable(url: string, start: string) {
  if (!sameSite(url, start) || SKIP_PAGE_EXT.test(url)) return false;
  const path = new URL(url).pathname.toLowerCase();
  return !/(^|\/)(wp-admin|wp-login|wp-json|feed|cart|checkout|my-account|login|logout|xmlrpc\.php)(\/|$)/.test(path);
}

/** Robots.txt rules for every crawler ("User-agent: *"): the paths we must not read. */
export function robotsDisallows(robots: string): string[] {
  const rules: string[] = [];
  let forAll = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const [key, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (/^user-agent$/i.test(key ?? "")) forAll = value === "*";
    else if (forAll && /^disallow$/i.test(key ?? "") && value) rules.push(value);
  }
  return rules;
}

export function allowedByRobots(url: string, disallows: string[]) {
  const { pathname, search } = new URL(url);
  const path = pathname + search;
  return !disallows.some((rule) => {
    const pattern = rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$");
    return new RegExp(`^${pattern}`).test(path);
  });
}

/** Page addresses listed in a sitemap.xml (or the sitemaps listed in a sitemap index). */
export function sitemapUrls(xml: string): { pages: string[]; sitemaps: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
  return /<sitemapindex/i.test(xml) ? { pages: [], sitemaps: locs } : { pages: locs, sitemaps: [] };
}

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const decode = (text: string) =>
  text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)));

/** The address of the biggest picture in a srcset ("a.jpg 300w, b.jpg 1200w" → b.jpg). */
function largestFromSrcset(srcset: string | undefined) {
  if (!srcset) return undefined;
  const options = srcset
    .split(",")
    .map((part) => part.trim().split(/\s+/))
    .filter((p) => p[0])
    .map(([src, size]) => ({ src, size: parseFloat(size ?? "1") || 1 }));
  return options.sort((a, b) => b.size - a.size)[0]?.src;
}

/** Converts the readable part of a page to Markdown (headings, paragraphs, lists, tables, links). */
function toMarkdown(root: HTMLElement, base: string): string {
  const lines: string[] = [];
  const inline = (el: HTMLElement): string =>
    el.childNodes
      .map((node) => {
        if (node.nodeType === 3) return decode(node.rawText);
        if (!(node instanceof Object) || !("tagName" in node)) return "";
        const child = node as HTMLElement;
        const tag = child.tagName?.toLowerCase();
        if (tag === "br") return "\n";
        if (tag === "a") {
          const text = clean(inline(child));
          const href = absoluteUrl(child.getAttribute("href"), base) ?? child.getAttribute("href");
          return text && href && !href.startsWith("#") ? `[${text}](${href})` : text;
        }
        if (tag === "strong" || tag === "b") {
          const text = clean(inline(child));
          return text ? `**${text}**` : "";
        }
        if (tag === "img") {
          const alt = clean(child.getAttribute("alt") ?? "");
          return alt ? `[image: ${alt}]` : "";
        }
        return inline(child);
      })
      .join("");

  const walk = (el: HTMLElement) => {
    for (const node of el.childNodes) {
      if (node.nodeType === 3) {
        const text = clean(decode(node.rawText));
        if (text) lines.push(text);
        continue;
      }
      const child = node as HTMLElement;
      const tag = child.tagName?.toLowerCase();
      if (!tag) continue;
      if (/^h[1-6]$/.test(tag)) {
        const text = clean(inline(child));
        if (text) lines.push(`\n${"#".repeat(Number(tag[1]))} ${text}\n`);
      } else if (tag === "p" || tag === "blockquote" || tag === "figcaption" || tag === "address") {
        const text = inline(child).split("\n").map(clean).filter(Boolean).join("  \n");
        if (text) lines.push(`${tag === "blockquote" ? "> " : ""}${text}\n`);
      } else if (tag === "li") {
        const text = clean(inline(child));
        if (text) lines.push(`- ${text}`);
      } else if (tag === "tr") {
        const cells = child.querySelectorAll("th,td").map((cell) => clean(inline(cell)).replace(/\|/g, "/"));
        if (cells.some(Boolean)) lines.push(`| ${cells.join(" | ")} |`);
      } else if (tag === "img") {
        const alt = clean(child.getAttribute("alt") ?? "");
        if (alt) lines.push(`[image: ${alt}]`);
      } else {
        walk(child);
      }
    }
  };
  walk(root);
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractPage(html: string, url: string): ExtractedPage {
  const root = parse(html, { comment: false, blockTextElements: { script: true, style: true, noscript: true, pre: true } });
  const meta = (selector: string) => clean(root.querySelector(selector)?.getAttribute("content") ?? "");

  // Facts that live outside the visible text
  const structuredData = root
    .querySelectorAll('script[type="application/ld+json"]')
    .map((s) => s.textContent.trim())
    .filter((s) => s.length > 0 && s.length < 20_000);
  const scripts = root.querySelectorAll("script").length;
  const iconHrefs = root
    .querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="shortcut icon"]')
    .map((l) => absoluteUrl(l.getAttribute("href"), url))
    .filter((u): u is string => Boolean(u));

  // Everything we can see in the page, including the menus and footer (contact details live there)
  const links = new Set<string>();
  const documents = new Set<string>();
  const emails = new Set<string>();
  const phones = new Set<string>();
  const social = new Set<string>();
  for (const a of root.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") ?? "";
    if (/^mailto:/i.test(href)) emails.add(decodeURIComponent(href.slice(7).split("?")[0]).trim().toLowerCase());
    else if (/^tel:/i.test(href)) phones.add(decodeURIComponent(href.slice(4)).replace(/[^\d+]/g, ""));
    const abs = absoluteUrl(href, url);
    if (!abs) continue;
    if (DOC_EXT.test(abs)) documents.add(abs);
    else if (SOCIAL.test(new URL(abs).hostname)) social.add(abs);
    else if (IMG_EXT.test(abs)) continue;
    else links.add(abs);
  }

  const images = new Map<string, ExtractedImage>();
  const addImage = (src: string | undefined, alt: string, logoHint: boolean) => {
    const abs = absoluteUrl(src, url);
    if (!abs || images.has(abs)) return;
    images.set(abs, { url: abs, alt: clean(alt), logo: logoHint || /logo/i.test(abs) });
  };
  for (const img of root.querySelectorAll("img")) {
    const src =
      largestFromSrcset(img.getAttribute("srcset") ?? img.getAttribute("data-srcset")) ??
      img.getAttribute("data-src") ??
      img.getAttribute("data-lazy-src") ??
      img.getAttribute("src");
    const hint = [img.getAttribute("class"), img.getAttribute("id"), img.getAttribute("alt"), img.parentNode?.getAttribute?.("class")].join(" ");
    addImage(src, img.getAttribute("alt") ?? "", /logo|brand/i.test(hint));
  }
  for (const source of root.querySelectorAll("picture source")) addImage(largestFromSrcset(source.getAttribute("srcset")), "", false);
  for (const el of root.querySelectorAll("[style*='url(']")) {
    for (const m of (el.getAttribute("style") ?? "").matchAll(/url\((['"]?)([^'")]+)\1\)/g)) addImage(m[2], "", false);
  }
  const ogImage = meta('meta[property="og:image"]');
  if (ogImage) addImage(ogImage, "Share image (og:image)", false);
  for (const icon of iconHrefs) addImage(icon, "Site icon", true);

  const embeds = root
    .querySelectorAll("iframe[src]")
    .map((f) => absoluteUrl(f.getAttribute("src"), url))
    .filter((u): u is string => Boolean(u));

  // The readable text: the main area if the page marks one, without menus, scripts and forms' hidden bits
  for (const el of root.querySelectorAll("script, style, noscript, svg, template, iframe")) el.remove();
  const main = root.querySelector("main") ?? root.querySelector("[role=main]") ?? root.querySelector("article") ?? root.querySelector("body") ?? root;
  const markdown = toMarkdown(main, url);

  // Emails and phone numbers written as text
  const bodyText = clean(decode(root.querySelector("body")?.textContent ?? ""));
  for (const m of bodyText.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) emails.add(m[0].toLowerCase());
  for (const m of bodyText.matchAll(/(?:\+44\s?|\b0)(?:\d[\s-]?){9,10}\b/g)) phones.add(m[0].replace(/[^\d+]/g, ""));

  return {
    url,
    title: clean(decode(root.querySelector("title")?.textContent ?? "")) || meta('meta[property="og:title"]'),
    description: meta('meta[name="description"]') || meta('meta[property="og:description"]'),
    headings: root
      .querySelectorAll("h1, h2, h3")
      .map((h) => clean(decode(h.textContent)))
      .filter(Boolean)
      .slice(0, 40),
    markdown,
    links: [...links],
    images: [...images.values()],
    documents: [...documents],
    emails: [...emails].filter((e) => !/\.(png|jpe?g|gif|webp|svg)$/.test(e) && !/@(sentry[.-]|[\w.-]*wixpress\.com$)/.test(e)),
    phones: [...phones].filter((p) => p.replace(/\D/g, "").length >= 10),
    social: [...social],
    embeds,
    structuredData,
    scriptHeavy: markdown.length < 400 && scripts > 5,
  };
}

/** A safe, readable file name from an address ("/about-us/" → "about-us"). */
export function slugFor(url: string, used: Set<string>) {
  const { pathname, search } = new URL(url);
  let base =
    (pathname + (search ? `-${search}` : ""))
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 80) || "home";
  if (used.has(base)) {
    let n = 2;
    while (used.has(`${base}-${n}`)) n++;
    base = `${base}-${n}`;
  }
  used.add(base);
  return base;
}
