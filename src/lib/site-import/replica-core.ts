/**
 * Exact website copies ("make a replica of this website"): the parts that don't need a browser or
 * the network, kept apart so they can be tested on their own.
 *
 * The browser step (replica.ts) saves each page as it looked after its scripts ran, with every
 * address of a file (style, font, picture, icon) replaced by a placeholder "baba-asset:<n>" and
 * every link to another page of the site by "baba-page:<n>". Once the files are downloaded, the
 * placeholders become relative links (finalizeText), so the copy works under any address: the
 * preview link, the live address or a path like example.com/shop.
 */

/** FNV-1a: a short, stable id for names (not for security). */
function shortHash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

function slug(part: string) {
  let decoded = part;
  try {
    decoded = decodeURIComponent(part);
  } catch {
    /* keep it as it is */
  }
  return decoded
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^\.+/, "")
    .slice(0, 60);
}

/** Where a page of the site is saved: "/" → index.html, "/about" → about/index.html, "/a/b.html" → a/b.html. */
export function pagePathFor(raw: string): string {
  const url = new URL(raw);
  const parts = url.pathname
    .split("/")
    .map(slug)
    .filter((p) => p && p !== "." && p !== "..");
  let path: string;
  const last = parts[parts.length - 1];
  if (last && /\.html?$/.test(last) && !url.search) path = parts.join("/");
  else {
    if (last && /\.html?$/.test(last)) parts[parts.length - 1] = last.replace(/\.html?$/, "");
    if (url.search) {
      const name = parts.pop() ?? "page";
      parts.push(`${name}-${shortHash(url.search)}`);
    }
    path = parts.length ? `${parts.join("/")}/index.html` : "index.html";
  }
  return path;
}

/** The link from one saved file to another, e.g. about/index.html → assets/a.css = ../assets/a.css. */
export function relativePath(from: string, to: string) {
  const fromDir = from.split("/").slice(0, -1);
  const target = to.split("/");
  let common = 0;
  while (common < fromDir.length && common < target.length - 1 && fromDir[common] === target[common]) common++;
  return [...Array(fromDir.length - common).fill(".."), ...target.slice(common)].join("/");
}

const EXT_BY_TYPE: Record<string, string> = {
  "text/css": "css",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "font/woff2": "woff2",
  "font/woff": "woff",
  "font/ttf": "ttf",
  "font/otf": "otf",
  "application/font-woff": "woff",
  "application/font-woff2": "woff2",
  "application/x-font-ttf": "ttf",
  "application/vnd.ms-fontobject": "eot",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "application/pdf": "pdf",
};
const KNOWN_EXT = /\.(css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|pdf)$/i;

/** A unique file name in assets/ for a downloaded file, readable and with the right ending. */
export function assetPathFor(raw: string, contentType: string, used: Set<string>) {
  const url = new URL(raw);
  const base = url.pathname.split("/").filter(Boolean).pop() ?? "file";
  const typeExt = EXT_BY_TYPE[contentType.split(";")[0].trim().toLowerCase()];
  const ownExt = KNOWN_EXT.exec(base)?.[1]?.toLowerCase().replace("jpeg", "jpg");
  const ext = typeExt ?? ownExt ?? "bin";
  const name = slug(base.replace(KNOWN_EXT, "")).replace(/\./g, "-").slice(0, 40) || "file";
  let path = `assets/${name}-${shortHash(raw)}.${ext}`;
  for (let n = 2; used.has(path); n++) path = `assets/${name}-${shortHash(raw)}-${n}.${ext}`;
  used.add(path);
  return path;
}

function resolve(ref: string, base: string) {
  try {
    const url = new URL(ref, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Replaces every file a style sheet uses (url(...) and @import) with a placeholder from `register`.
 * Inline pictures (data:) and references inside the page (#id) stay as they are.
 */
export function rewriteCss(css: string, cssUrl: string, register: (url: string, kind: "css" | "file") => string) {
  const imported = css.replace(/@import\s+(?:url\(\s*(["']?)([^"')\s;]+)\1\s*\)|(["'])([^"']+)\3)/gi, (match, _q: string, inUrl: string, _q2: string, inQuotes: string) => {
    const abs = resolve(inUrl ?? inQuotes, cssUrl);
    return abs ? `@import url("${register(abs, "css")}")` : match;
  });
  return imported.replace(/url\(\s*(["']?)([^"')]*?)\1\s*\)/gi, (match, _q: string, ref: string) => {
    const value = ref.trim();
    if (!value || value.startsWith("#") || /^(data|blob|about|baba-asset):/i.test(value)) return match;
    const abs = resolve(value, cssUrl);
    return abs ? `url("${register(abs, "file")}")` : match;
  });
}

export type Targets = {
  /** Saved path of file n, or null if it couldn't be copied */
  asset: (n: number) => string | null;
  /** The real address of file n (used when it couldn't be copied) */
  assetUrl: (n: number) => string | null;
  page: (n: number) => string | null;
  pageUrl: (n: number) => string | null;
};

/** Turns the placeholders in a saved page or style sheet into relative links (or the real address). */
export function finalizeText(text: string, fromPath: string, targets: Targets) {
  return text.replace(/baba-(asset|page):(\d+)/g, (_m, kind: string, index: string) => {
    const n = Number(index);
    const saved = kind === "asset" ? targets.asset(n) : targets.page(n);
    if (saved) return relativePath(fromPath, saved);
    return (kind === "asset" ? targets.assetUrl(n) : targets.pageUrl(n)) ?? "";
  });
}

export type FormField = { type?: string; name?: string; autocomplete?: string };

/**
 * Forms a copied website must never use to collect real details: sign-in forms (a password or a
 * one-time code) and payment forms (card or bank details). Returns why, or null for an ordinary form.
 */
export function formBlockReason(fields: FormField[]): "sign-in" | "payment" | null {
  for (const field of fields) {
    const type = (field.type ?? "").toLowerCase();
    const auto = (field.autocomplete ?? "").toLowerCase();
    const name = (field.name ?? "").toLowerCase();
    if (/(^|\s)cc-/.test(auto) || /card.?(num|no)|cardnumber|\bcvv|cvc|cvv2|security.?code|expir|\biban\b|sort.?code|account.?num|routing/.test(name))
      return "payment";
    if (type === "password" || /current-password|new-password|one-time-code/.test(auto) || /^(otp|passcode|pin|password|passwd|pwd)$/.test(name)) return "sign-in";
  }
  return null;
}

/** True when the person asks for an exact copy of a website (not a redesign or a look-alike). */
export function wantsExactCopy(message: string) {
  const m = message.toLowerCase();
  if (/\b(replica|replicate|clone|mirror)\b/.test(m)) return true;
  if (/\b(exact|identical|same as it is|100\s*%|pixel[- ]perfect)\b/.test(m) && /\b(copy|site|website|page|same)\b/.test(m)) return true;
  return false;
}
