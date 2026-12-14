import { HTMLElement, parse, TextNode, type Node } from "node-html-parser";

/**
 * Multi-language websites, the part that doesn't need the database or Claude (so unit tests use it
 * directly). A language is added by copying every page into a folder named after it (fr/index.html,
 * fr/menu/index.html…) with the visible words translated, links to pictures and styles pointing one
 * folder up, the page's language set, and a small language switcher on every page.
 */

export type SiteFile = { path: string; bytes: Uint8Array; type: string };

export const LANGUAGES: Record<string, { name: string; native: string; rtl?: boolean }> = {
  en: { name: "English", native: "English" },
  ar: { name: "Arabic", native: "العربية", rtl: true },
  bn: { name: "Bengali", native: "বাংলা" },
  cy: { name: "Welsh", native: "Cymraeg" },
  de: { name: "German", native: "Deutsch" },
  es: { name: "Spanish", native: "Español" },
  fr: { name: "French", native: "Français" },
  hi: { name: "Hindi", native: "हिन्दी" },
  it: { name: "Italian", native: "Italiano" },
  ja: { name: "Japanese", native: "日本語" },
  nl: { name: "Dutch", native: "Nederlands" },
  pa: { name: "Punjabi", native: "ਪੰਜਾਬੀ" },
  pl: { name: "Polish", native: "Polski" },
  pt: { name: "Portuguese", native: "Português" },
  ro: { name: "Romanian", native: "Română" },
  ru: { name: "Russian", native: "Русский" },
  tr: { name: "Turkish", native: "Türkçe" },
  uk: { name: "Ukrainian", native: "Українська" },
  ur: { name: "Urdu", native: "اردو", rtl: true },
  zh: { name: "Chinese (Simplified)", native: "简体中文" },
};

export type Translator = (texts: string[]) => Promise<string[]>;

const SKIP_TAGS = new Set(["script", "style", "noscript", "code", "pre", "kbd", "samp", "svg", "math", "template", "textarea", "iframe"]);
const TEXT_ATTRIBUTES = ["alt", "title", "placeholder", "aria-label"];
const META_CONTENT = /^(description|og:title|og:description|twitter:title|twitter:description)$/i;
const SWITCHER = "data-baba-languages";
const HAS_LETTER = /\p{L}/u;
const isHtml = (path: string) => /\.html?$/i.test(path);
const decoder = new TextDecoder();
const encoder = new TextEncoder();

const parseHtml = (html: string) => parse(html, { comment: true, blockTextElements: { script: true, style: true, noscript: true, pre: true, textarea: true } });
const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One piece of text on a page: a text node, or an attribute of an element. */
type Slot = { text: string; set: (translated: string) => void };

function skipped(element: HTMLElement) {
  return (
    SKIP_TAGS.has(element.rawTagName?.toLowerCase() ?? "") ||
    element.getAttribute("translate")?.toLowerCase() === "no" ||
    element.classList?.contains("notranslate") ||
    element.hasAttribute(SWITCHER)
  );
}

function slotsOf(root: HTMLElement): Slot[] {
  const slots: Slot[] = [];
  const visit = (node: Node) => {
    if (node instanceof TextNode) {
      const raw = node.rawText;
      if (raw.trimStart().startsWith("<!")) return; // the doctype
      const text = node.text.trim();
      if (!text || !HAS_LETTER.test(text)) return;
      const before = /^\s*/.exec(raw)![0];
      const after = /\s*$/.exec(raw)![0];
      slots.push({ text, set: (t) => (node.rawText = `${before}${escapeText(t)}${after}`) });
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.rawTagName && skipped(node)) return;
    const tag = node.rawTagName?.toLowerCase();
    const attribute = (name: string) => {
      const value = node.getAttribute(name)?.trim();
      if (value && HAS_LETTER.test(value)) slots.push({ text: value, set: (t) => node.setAttribute(name, t) });
    };
    if (tag === "meta" && META_CONTENT.test(node.getAttribute("name") ?? node.getAttribute("property") ?? "")) attribute("content");
    for (const name of TEXT_ATTRIBUTES) attribute(name);
    if (tag === "input" && /^(submit|button|reset)$/i.test(node.getAttribute("type") ?? "")) attribute("value");
    for (const child of node.childNodes) visit(child);
  };
  visit(root);
  return slots;
}

/** The pieces of text on a page that would be translated, in page order. */
export function segmentsOf(html: string) {
  return slotsOf(parseHtml(html)).map((s) => s.text);
}

/** A JSON list of exactly `count` strings in Claude's answer, or null. */
export function parseTranslations(text: string, count: number): string[] | null {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  try {
    const list = JSON.parse(text.slice(start, end + 1)) as unknown;
    return Array.isArray(list) && list.length === count && list.every((x) => typeof x === "string") ? (list as string[]) : null;
  } catch {
    return null;
  }
}

/** Language folders already in a version (fr/, ar/…). */
export function languagesIn(paths: string[]) {
  const found = new Set<string>();
  for (const path of paths) {
    const first = path.split("/")[0];
    if (path.includes("/") && isHtml(path) && Object.hasOwn(LANGUAGES, first)) found.add(first);
  }
  return [...found].sort();
}

const inFolder = (path: string, languages: string[]) => languages.some((l) => path.startsWith(`${l}/`));

/** The website's own language, from its home page (English when it doesn't say). */
export function siteLanguage(files: SiteFile[]) {
  const home = files.find((f) => f.path === "index.html") ?? files.find((f) => isHtml(f.path) && !f.path.includes("/"));
  const lang = home ? /<html\b[^>]*\blang\s*=\s*["']?([a-zA-Z]{2,3})/i.exec(decoder.decode(home.bytes))?.[1]?.toLowerCase() : null;
  return lang || "en";
}

const label = (code: string) => LANGUAGES[code]?.native ?? code.toUpperCase();

/** A link from the page at `from` to the file at `to`, both paths from the site's root. */
function relative(from: string, to: string) {
  const fromDirs = from.split("/").slice(0, -1);
  const toParts = to.split("/");
  let common = 0;
  while (common < fromDirs.length && common < toParts.length - 1 && fromDirs[common] === toParts[common]) common++;
  return [...fromDirs.slice(common).map(() => ".."), ...toParts.slice(common)].join("/");
}

/** True for a link relative to the page (not https:, /root, #, ?, mailto:, data:…). */
const isRelative = (url: string) => Boolean(url) && !/^([a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(url);
/** Links to other pages stay inside the language folder; everything else (pictures, styles) goes one folder up. */
const pointsToPage = (url: string) => {
  const path = url.split(/[?#]/)[0];
  return path === "" || path.endsWith("/") || isHtml(path) || path === "." || path === "..";
};
const upOne = (url: string) => (isRelative(url) && !pointsToPage(url) ? `../${url}` : url);

function fixLinks(root: HTMLElement) {
  for (const element of root.querySelectorAll("[href], [src], [srcset], [poster], [data-src], [action]")) {
    for (const name of ["href", "src", "poster", "data-src", "action"]) {
      const value = element.getAttribute(name);
      if (value) element.setAttribute(name, upOne(value.trim()));
    }
    const srcset = element.getAttribute("srcset");
    if (srcset) {
      element.setAttribute(
        "srcset",
        srcset
          .split(",")
          .map((part) => {
            const [url, ...rest] = part.trim().split(/\s+/);
            return [upOne(url), ...rest].join(" ");
          })
          .join(", "),
      );
    }
  }
}

function setLanguage(root: HTMLElement, lang: string) {
  const html = root.querySelector("html");
  if (!html) return;
  html.setAttribute("lang", lang);
  if (LANGUAGES[lang]?.rtl) html.setAttribute("dir", "rtl");
  else html.removeAttribute("dir");
}

/** Puts the language switcher on a page (replacing any earlier one); none when there's only one language. */
function setSwitcher(root: HTMLElement, pagePath: string, pageLang: string, sourcePath: string, siteLang: string, languages: string[]) {
  for (const old of root.querySelectorAll(`[${SWITCHER}]`)) old.remove();
  if (languages.length < 2) return;
  const all = [siteLang, ...languages.filter((l) => l !== siteLang)];
  const links = all
    .map((lang) => {
      const target = lang === siteLang ? sourcePath : `${lang}/${sourcePath}`;
      const current = lang === pageLang;
      return `<a href="${relative(pagePath, target)}" lang="${lang}" hreflang="${lang}"${current ? ' aria-current="page"' : ""} style="color:inherit;text-decoration:${current ? "none;font-weight:700" : "underline"}">${escapeText(label(lang))}</a>`;
    })
    .join('<span aria-hidden="true"> · </span>');
  const nav = `<nav ${SWITCHER} aria-label="Languages" dir="auto" style="position:fixed;bottom:12px;right:12px;z-index:2147483000;background:#fff;color:#111;border:1px solid #ccc;border-radius:999px;padding:6px 12px;font:14px/1.4 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15)">${links}</nav>`;
  (root.querySelector("body") ?? root).insertAdjacentHTML("beforeend", nav);
}

const toFile = (path: string, html: string): SiteFile => ({ path, bytes: encoder.encode(html), type: "text/html; charset=utf-8" });

/** Puts an up-to-date switcher on every page: the originals and every language folder. */
function refreshSwitchers(files: SiteFile[], siteLang: string, languages: string[]) {
  const all = [siteLang, ...languages];
  return files.map((file) => {
    if (!isHtml(file.path)) return file;
    const lang = languages.find((l) => file.path.startsWith(`${l}/`));
    const sourcePath = lang ? file.path.slice(lang.length + 1) : file.path;
    const root = parseHtml(decoder.decode(file.bytes));
    setSwitcher(root, file.path, lang ?? siteLang, sourcePath, siteLang, all);
    return toFile(file.path, root.toString());
  });
}

/**
 * The website with `lang` added (or done again): every page copied into `lang/` and translated.
 * `translate` gets each distinct piece of text once and returns them in the same order.
 */
export async function addLanguage(files: SiteFile[], lang: string, translate: Translator) {
  if (!Object.hasOwn(LANGUAGES, lang)) throw new Error("Choose a language from the list.");
  const siteLang = siteLanguage(files);
  if (lang === siteLang) throw new Error(`The website is already in ${LANGUAGES[lang].name}.`);
  const existing = languagesIn(files.map((f) => f.path)).filter((l) => l !== lang);
  const kept = files.filter((f) => !f.path.startsWith(`${lang}/`));
  const sources = kept.filter((f) => isHtml(f.path) && !inFolder(f.path, existing));
  if (!sources.length) throw new Error("This version has no pages to translate.");

  const pages = sources.map((file) => {
    const root = parseHtml(decoder.decode(file.bytes));
    for (const old of root.querySelectorAll(`[${SWITCHER}]`)) old.remove();
    return { file, root, slots: slotsOf(root) };
  });
  const unique = [...new Set(pages.flatMap((p) => p.slots.map((s) => s.text)))];
  const translated = unique.length ? await translate(unique) : [];
  if (translated.length !== unique.length) throw new Error("The translation came back incomplete. Please try again.");
  const lookup = new Map(unique.map((text, i) => [text, translated[i]]));

  const added = pages.map(({ file, root, slots }) => {
    for (const slot of slots) slot.set(lookup.get(slot.text) ?? slot.text);
    setLanguage(root, lang);
    fixLinks(root);
    return toFile(`${lang}/${file.path}`, root.toString());
  });
  const languages = [...existing, lang].sort();
  return {
    files: refreshSwitchers([...kept, ...added], siteLang, languages),
    pages: added.length,
    segments: pages.reduce((n, p) => n + p.slots.length, 0),
    distinct: unique.length,
  };
}

/** The website without `lang`: its folder removed and the switchers updated. */
export function removeLanguage(files: SiteFile[], lang: string) {
  const siteLang = siteLanguage(files);
  const remaining = languagesIn(files.map((f) => f.path)).filter((l) => l !== lang);
  return refreshSwitchers(
    files.filter((f) => !f.path.startsWith(`${lang}/`)),
    siteLang,
    remaining,
  );
}
