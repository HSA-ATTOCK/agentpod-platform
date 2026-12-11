/**
 * The check of a website's real link after Baba publishes it: which pages to open, what counts as
 * broken, and the report Baba gets back (live-check.ts opens the pages in a real browser).
 * QA tests a site on its own computer before it's published; this sees what a visitor sees, after
 * Baba has filled in the site's address and with the preview's security rules, so a site that only
 * breaks once it's online is caught before anyone is given the link.
 * No "server-only" import: unit tests use this file directly.
 */

export type PageReport = {
  /** The page's path on the site, e.g. "/" or "/about" */
  path: string;
  device: "laptop" | "phone";
  /** The HTTP status of the page itself (null: no answer) */
  status: number | null;
  /** It turned into Next.js's "This page couldn't load" screen */
  errorScreen: boolean;
  /** It showed text, then went blank */
  blank: boolean;
  /** Uncaught script errors */
  scriptErrors: string[];
  /** Errors the browser printed (blocked requests, errors a page caught and logged) */
  consoleErrors: string[];
  /** "<status or reason> <url>" for files that didn't load */
  failedRequests: string[];
  /** Clicking a link to another page (the way most visitors move around); moved: the address changed */
  navigation?: { to: string; moved: boolean; errorScreen: boolean; scriptErrors: string[] };
};

const SKIP_SEGMENT = /^(?:_|\+)|^(?:404|500)$/;

/** The site's pages from its files: the home page first, then the others (top-level first), at most `max`. */
export function pagesToCheck(paths: string[], max = 8) {
  const pages: string[] = [];
  for (const file of paths) {
    if (!/\.html?$/i.test(file)) continue;
    const parts = file.replace(/\.html?$/i, "").split("/");
    if (parts.some((part) => SKIP_SEGMENT.test(part))) continue;
    if (parts.length === 1 && parts[0] === "index") pages.push("/");
    else if (parts[parts.length - 1] === "index") pages.push(`/${parts.slice(0, -1).join("/")}/`);
    else pages.push(`/${parts.join("/")}`);
  }
  const depth = (p: string) => p.replace(/\/$/, "").split("/").length;
  return [...new Set(pages)].sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : depth(a) - depth(b) || a.localeCompare(b))).slice(0, max);
}

/** Next.js's own error screen (shown when the page's scripts crash), in its old and new wording. */
export const isErrorScreen = (text: string) => /This page couldn[’']t load|Application error: a (?:client|server)-side exception has occurred/i.test(text);

/** Browser messages that only repeat a failed file (those are listed with their address instead). */
export const isNoise = (text: string) => /^Failed to load resource:/i.test(text);

const MAX_LINES = 12;
const short = (s: string) => (s.length > 220 ? `${s.slice(0, 217)}...` : s);

/** A file the page can't work without: one of the site's own scripts or style sheets. */
function essentialFile(entry: string, siteUrl: string) {
  const url = entry.split(" ").slice(1).join(" ");
  return url.startsWith(siteUrl) && /\.(?:m?js|css)(?:\?.*)?$/i.test(url);
}

/** True when visitors can't use the page: it didn't open, crashed, went blank, or lost its scripts or styles. */
function blocking(report: PageReport, siteUrl: string) {
  return (
    report.status !== 200 ||
    report.errorScreen ||
    report.blank ||
    report.scriptErrors.length > 0 ||
    report.failedRequests.some((entry) => essentialFile(entry, siteUrl)) ||
    Boolean(report.navigation && (!report.navigation.moved || report.navigation.errorScreen || report.navigation.scriptErrors.length > 0))
  );
}

const CRASH = `turned into the error screen "This page couldn't load" a moment after it appeared`;

function problemsOf(report: PageReport) {
  const out: string[] = [];
  if (report.status === null) out.push("didn't open (no answer)");
  else if (report.status !== 200) out.push(`answered ${report.status} instead of the page`);
  if (report.errorScreen) out.push(CRASH);
  if (report.blank) out.push("went blank a moment after it appeared");
  for (const e of report.scriptErrors) out.push(`script error: ${short(e)}`);
  for (const r of report.failedRequests) out.push(`file didn't load: ${short(r)}`);
  for (const e of report.consoleErrors) out.push(`browser error: ${short(e)}`);
  if (report.navigation) {
    const after = `after clicking the link to ${report.navigation.to}`;
    if (!report.navigation.moved) out.push(`clicking the link to ${report.navigation.to} did nothing: the visitor stayed on this page (the next page's data didn't load)`);
    if (report.navigation.errorScreen) out.push(`${after}: ${CRASH}`);
    for (const e of report.navigation.scriptErrors) out.push(`${after}: script error: ${short(e)}`);
  }
  return out;
}

const FIX =
  "Fix: send these exact problems to the Website Builder. Like a live site, the preview only runs the site's own code: no eval() or new Function(), no scripts loaded from other sites, fetch() only to the site's own address (forms post to __BABA_FORM_ENDPOINT__ with a normal form submit), and no iframes; anything that reads the browser's storage or the address must also work when it's empty. Then rebuild both zips, have the QA Reviewer check again, and publish again with the same site_id.";

/** The report Baba gets after publishing. ok: nothing to fix; broken: visitors can't use the site. */
export function describeLiveCheck(siteUrl: string, reports: PageReport[] | null, reason?: string) {
  if (!reports) {
    return {
      ok: true,
      broken: false,
      text: `Baba couldn't check the real link in a browser this time (${reason ?? "unknown reason"}). The QA Reviewer's checks still apply.`,
    };
  }
  const pages = new Set(reports.map((r) => r.path)).size;
  const devices = [...new Set(reports.map((r) => r.device))];
  const where = devices.length > 1 ? "on a laptop and phone screen" : `on a ${devices[0] ?? "laptop"} screen`;
  const clicked = reports.some((r) => r.navigation) ? ", and clicked a link between pages" : "";
  const checked = `Baba's server opened ${pages} page${pages === 1 ? "" : "s"} of the real link in a browser ${where}, like a visitor, waited for each to finish loading${clicked}`;

  // The same problem on the laptop and the phone is listed once
  const lines = new Map<string, Set<string>>();
  for (const report of reports) {
    for (const problem of problemsOf(report)) {
      const key = `${report.path}: ${problem}`;
      if (!lines.has(key)) lines.set(key, new Set());
      lines.get(key)!.add(report.device);
    }
  }
  if (!lines.size) return { ok: true, broken: false, text: `Checked the real link: ${checked}: no errors.` };

  const listed = [...lines].slice(0, MAX_LINES).map(([line, on]) => `- ${line}${on.size === 1 && devices.length > 1 ? ` (${[...on][0]})` : ""}`);
  if (lines.size > MAX_LINES) listed.push(`- ...and ${lines.size - MAX_LINES} more`);
  const broken = reports.some((r) => blocking(r, siteUrl));
  const head = broken
    ? `NOT WORKING: ${checked}, and the site breaks for visitors. Don't give this link to the user yet.`
    : `Checked the real link: ${checked}. It works, but fix these before you share it:`;
  const tail = broken
    ? `${FIX} Share the link only once this check passes. If the same problem is still there after one rebuild, it may be in Baba's publishing rather than the site: stop, tell the user plainly that the preview isn't working yet and what was tried, and don't share the link.`
    : FIX;
  return { ok: false, broken, text: [head, ...listed, tail].join("\n") };
}

/** Baba's reply from site_publish_preview: where the site is, the check of its real link, and what to do next. */
export function previewReply(site: { name: string; version: number; fileCount: number; url: string; siteId: string }, check: { broken: boolean; text: string }) {
  const lines = [`Published "${site.name}" version ${site.version} (${site.fileCount} files).`, `Preview link: ${site.url}`, `site_id: ${site.siteId}`, check.text];
  if (!check.broken) lines.push("Share this link with the user. It works for 30 days after the last update; the user can manage versions on the Websites page.");
  lines.push("For changes, rebuild and publish again with this site_id (or the same zip name): the same link then shows the new version.");
  return { text: lines.join("\n"), isError: check.broken };
}
