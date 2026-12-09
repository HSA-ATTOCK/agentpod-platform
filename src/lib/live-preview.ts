/**
 * The live preview beside the chat (src/components/ask/live-preview.tsx): website files arrive as
 * Baba writes them (`site_file` events) and are shown as a page in a locked-down frame.
 * Pure functions, so they can be tested without a browser.
 */

export type LiveFiles = Record<string, string>;

export type SiteFileEvent = { path: string; content?: string; edit?: { old: string; new: string; all: boolean }; agent?: string };

export type LiveSite = {
  files: LiveFiles;
  /** The file written or edited last, and a bit of text from the change (to light it up). */
  last: { path: string; highlight: string } | null;
  /** Goes up with every change (re-render, replay the sweep). */
  version: number;
};

export const EMPTY_SITE: LiveSite = { files: {}, last: null, version: 0 };

const isPage = (path: string) => /\.html?$/i.test(path);

/** Applies a write or an edit. An edit of a file the browser never saw, or that doesn't match, is skipped. */
export function applySiteFile(site: LiveSite, event: SiteFileEvent): LiveSite {
  const path = normalise(event.path);
  if (event.content !== undefined) {
    return { files: { ...site.files, [path]: event.content }, last: { path, highlight: "" }, version: site.version + 1 };
  }
  const before = site.files[path];
  if (!event.edit || before === undefined || !event.edit.old || !before.includes(event.edit.old)) return site;
  const after = event.edit.all ? before.split(event.edit.old).join(event.edit.new) : before.replace(event.edit.old, () => event.edit!.new);
  return { files: { ...site.files, [path]: after }, last: { path, highlight: highlightText(event.edit.new) }, version: site.version + 1 };
}

/** Collapses "./" and "../" in a path ("/site/css/../a.css" → "/site/a.css"). */
export function normalise(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `${path.startsWith("/") ? "/" : ""}${out.join("/")}`;
}

/** Where `ref` (an href or src in `from`) points among the files, or null for other websites, anchors and data. */
export function resolveRef(from: string, ref: string): string | null {
  const clean = ref.trim().split(/[?#]/)[0];
  if (!clean || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(clean)) return null;
  if (clean.startsWith("/")) return null; // a root path: the site's root isn't known here
  const dir = from.slice(0, from.lastIndexOf("/") + 1);
  return normalise(dir + clean);
}

/** The web pages among the files, index first, then in the order they were written. */
export function pagesOf(files: LiveFiles): string[] {
  const pages = Object.keys(files).filter(isPage);
  const index = pages.findIndex((p) => /(^|\/)index\.html?$/i.test(p));
  if (index > 0) pages.unshift(pages.splice(index, 1)[0]);
  return pages;
}

/** Up to 60 characters of visible text from an edit, used to find and light up what changed. */
export function highlightText(fragment: string): string {
  const text = fragment
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  // The longest run of words between tags is the most distinctive
  const runs = fragment
    .split(/<[^>]*>/)
    .map((r) => r.replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim())
    .filter((r) => r.length >= 4 && !/[{};]/.test(r));
  const best = runs.sort((a, b) => b.length - a.length)[0] ?? (/[{};]/.test(text) ? "" : text);
  return best.slice(0, 60);
}

/**
 * The page's own rules, put first in its <head>: it may run its own scripts and use https images,
 * fonts and scripts (it's in an opaque, sandboxed frame), but it can't send data anywhere
 * (connect-src and form-action are 'none').
 */
export const LIVE_CSP =
  "default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src 'none'; form-action 'none'; base-uri 'none'";

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
const attrValue = (match: RegExpMatchArray | null) => (match ? (match[1] ?? match[2] ?? match[3] ?? "") : "");
const svgData = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const PLACEHOLDER = svgData(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260"><rect width="100%" height="100%" fill="#e5e7eb"/><text x="50%" y="50%" fill="#6b7280" font-family="sans-serif" font-size="16" text-anchor="middle">Image coming soon</text></svg>',
);

/**
 * Builds the page for the frame: the site's own CSS and scripts put inline (the frame can't load
 * them from the agent's computer), SVG images inlined, other local images shown as placeholders,
 * and a small helper that keeps links between pages inside the preview, lights up `highlight` and
 * keeps the scroll position across re-renders.
 */
export function buildSrcdoc(files: LiveFiles, page: string, options: { highlight?: string; scrollY?: number } = {}): string {
  let html = files[page] ?? "";
  // Stylesheets: <link rel="stylesheet" href="css/site.css">
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) return tag;
    const target = resolveRef(page, attrValue(attr(tag, "href")));
    if (target === null || files[target] === undefined) return tag;
    return `<style data-file="${escapeAttr(target)}">${files[target].replace(/<\/style/gi, "<\\/style")}</style>`;
  });
  // Scripts: <script src="js/app.js"></script>
  html = html.replace(/<script\b([^>]*)>\s*<\/script>/gi, (whole, attrs: string) => {
    const target = resolveRef(page, attrValue(attr(` ${attrs}`, "src")));
    if (target === null || files[target] === undefined) return whole;
    const type = attrValue(attr(` ${attrs}`, "type"));
    return `<script${type ? ` type="${escapeAttr(type)}"` : ""} data-file="${escapeAttr(target)}">${files[target].replace(/<\/script/gi, "<\\/script")}</script>`;
  });
  // Images: SVGs it has inline, anything else local as a placeholder (only text files come through)
  html = html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = attrValue(attr(tag, "src"));
    const target = resolveRef(page, src);
    if (target === null) return tag;
    const replacement = files[target] !== undefined && /\.svg$/i.test(target) ? svgData(files[target]) : PLACEHOLDER;
    return tag.replace(/\ssrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, ` src="${replacement}"`);
  });

  const head = `<meta http-equiv="Content-Security-Policy" content="${LIVE_CSP}"><meta name="referrer" content="no-referrer">`;
  const settings = JSON.stringify({ page, highlight: options.highlight ?? "", scrollY: Math.max(0, Math.round(options.scrollY ?? 0)) }).replace(/</g, "\\u003c");
  const helper = `<script data-baba-live>(function(){var s=${settings};
function send(m){try{parent.postMessage(Object.assign({babaLive:true},m),"*")}catch(e){}}
document.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a)return;var h=a.getAttribute("href")||"";if(h.charAt(0)==="#")return;e.preventDefault();if(!/^[a-z][a-z0-9+.-]*:|^\\/\\//i.test(h))send({type:"navigate",from:s.page,href:h})},true);
document.addEventListener("submit",function(e){e.preventDefault()},true);
var t;addEventListener("scroll",function(){clearTimeout(t);t=setTimeout(function(){send({type:"scroll",y:scrollY})},120)},{passive:true});
function go(){if(s.scrollY)scrollTo(0,s.scrollY);if(!s.highlight)return;var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),n,el=null,k=s.highlight.toLowerCase();
while((n=w.nextNode())){if(n.nodeValue.replace(/\\s+/g," ").toLowerCase().indexOf(k)>=0){el=n.parentElement;break}}
if(!el){var f=k.slice(0,20);w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);while((n=w.nextNode())){if(f.length>3&&n.nodeValue.toLowerCase().indexOf(f)>=0){el=n.parentElement;break}}}
if(!el)return;var st=document.createElement("style");st.textContent="@keyframes babaGlow{0%{outline-color:rgba(163,230,53,.95);box-shadow:0 0 0 6px rgba(163,230,53,.35)}100%{outline-color:rgba(163,230,53,0);box-shadow:0 0 0 14px rgba(163,230,53,0)}}[data-baba-changed]{outline:3px solid rgba(163,230,53,.95);outline-offset:3px;border-radius:4px;animation:babaGlow 2.4s ease-out 1 forwards}@media (prefers-reduced-motion:reduce){[data-baba-changed]{animation:none}}";
document.head.appendChild(st);el.setAttribute("data-baba-changed","");el.scrollIntoView({block:"center",behavior:"instant"});send({type:"highlighted"})}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",go);else go()})();</script>`;

  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (tag) => `${tag}${head}`);
  else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, (tag) => `${tag}<head>${head}</head>`);
  else html = `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
  html = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${helper}</body>`) : `${html}${helper}`;
  return html;
}

function escapeAttr(value: string) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
