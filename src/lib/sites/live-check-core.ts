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
  /** Forms on this page that a test message was sent through (or that couldn't be) */
  forms?: FormReport[];
};

/**
 * A website form tested on the real link: a test message filled in and sent like a visitor would.
 * sent: it reached Baba and the page after it opened. not-connected: its action is still the
 * placeholder or another Baba site's; outside: it posts to another site (the preview blocks that);
 * nothing-happened: pressing send didn't send it; rejected: Baba's form service refused it (detail:
 * the status); next-missing / next-crashed: the page shown after sending is missing or crashes;
 * couldnt-fill: a field Baba couldn't fill in (detail says which), so it wasn't sent.
 */
export type FormReport = {
  name: string;
  outcome: "sent" | "not-connected" | "outside" | "nothing-happened" | "rejected" | "next-missing" | "next-crashed" | "couldnt-fill";
  detail?: string;
};

const formProblem = (form: FormReport): string | null => {
  const named = `the "${form.name}" form`;
  switch (form.outcome) {
    case "sent":
      return null;
    case "not-connected":
      return `${named} isn't connected to Baba (its action is "${form.detail ?? ""}"), so visitors' messages go nowhere: its action must be exactly __BABA_FORM_ENDPOINT__ with method="post"`;
    case "outside":
      return `${named} sends to another site (${form.detail ?? "unknown"}): the preview blocks that, so visitors' messages are lost. Use action="__BABA_FORM_ENDPOINT__" with method="post"`;
    case "nothing-happened":
      return `pressing the send button of ${named} did nothing: no message reached Baba`;
    case "rejected":
      return `${named} was sent, but Baba's form service answered ${form.detail ?? "with an error"} instead of taking it`;
    case "next-missing":
      return `after sending ${named}, visitors land on a page that doesn't exist (${form.detail ?? "unknown page"})`;
    case "next-crashed":
      return `after sending ${named}, the thank-you page turned into the error screen "This page couldn't load"`;
    case "couldnt-fill":
      return `Baba couldn't fill in ${named} by itself to test it (${form.detail ?? "a field"}), so it wasn't sent: check it by hand`;
  }
};

/** A form as found on the page: raw is its action attribute as written, action the full address it posts to. */
export type FoundForm = { name: string; raw: string; method: string; action: string };

/**
 * What to do with a form on the site: "send" a test message (it posts to this site's Baba form
 * address), report it (connected to nothing, or to another site, which the preview blocks), or
 * leave it alone (the site's own search, mail links).
 */
export function classifyForm(form: FoundForm, site: { siteUrl: string; endpoint?: string }): "send" | FormReport | null {
  if (form.raw.includes("__BABA_FORM_ENDPOINT__")) return { name: form.name, outcome: "not-connected", detail: form.raw };
  let target: URL;
  try {
    target = new URL(form.action);
  } catch {
    return null;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") return null;
  const address = `${target.origin}${target.pathname}`.replace(/\/+$/, "");
  if (site.endpoint && address === site.endpoint.replace(/\/+$/, "")) {
    return form.method === "post" ? "send" : { name: form.name, outcome: "not-connected", detail: `${form.raw} with method="${form.method}"` };
  }
  if (/\/api\/forms\//.test(target.pathname)) return site.endpoint ? { name: form.name, outcome: "not-connected", detail: form.raw } : null;
  if (target.origin === new URL(site.siteUrl).origin) return null;
  return { name: form.name, outcome: "outside", detail: target.hostname };
}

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

/**
 * Next.js page data a page fetches by itself to make its links faster (?_rsc= and __next.*.txt files).
 * Without it the links still work: Next.js then loads the whole next page instead. So it isn't counted
 * as broken, and all of it is one line in the report (one missing set made 21 lines and hid the rest).
 */
const PAGE_DATA = /\/__next\.[^/?]*\.txt(?:\?|$)|\.txt\?(?:.*&)?_rsc=/;
const pageDataUrl = (entry: string) => {
  const url = entry.split(" ").slice(1).join(" ");
  return PAGE_DATA.test(url) ? url.split("?")[0] : null;
};

/** True when visitors can't use the page: it didn't open, crashed, went blank, or lost its scripts or styles. */
function blocking(report: PageReport, siteUrl: string) {
  return (
    report.status !== 200 ||
    report.errorScreen ||
    report.blank ||
    report.scriptErrors.length > 0 ||
    report.failedRequests.some((entry) => essentialFile(entry, siteUrl)) ||
    Boolean(report.navigation && (!report.navigation.moved || report.navigation.errorScreen || report.navigation.scriptErrors.length > 0)) ||
    Boolean(report.forms?.some((form) => form.outcome !== "sent" && form.outcome !== "couldnt-fill"))
  );
}

const CRASH = `turned into the error screen "This page couldn't load" a moment after it appeared`;

type Problem = { text: string; blocking: boolean };

/** The page's problems; blocking: visitors can't use the page because of it (see blocking()). */
function problemsOf(report: PageReport, siteUrl: string) {
  const out: Problem[] = [];
  const add = (text: string, blocking: boolean) => out.push({ text, blocking });
  if (report.status === null) add("didn't open (no answer)", true);
  else if (report.status !== 200) add(`answered ${report.status} instead of the page`, true);
  if (report.errorScreen) add(CRASH, true);
  if (report.blank) add("went blank a moment after it appeared", true);
  for (const e of report.scriptErrors) add(`script error: ${short(e)}`, true);
  for (const r of report.failedRequests) if (!pageDataUrl(r)) add(`file didn't load: ${short(r)}`, essentialFile(r, siteUrl));
  for (const e of report.consoleErrors) add(`browser error: ${short(e)}`, false);
  if (report.navigation) {
    const after = `after clicking the link to ${report.navigation.to}`;
    if (!report.navigation.moved) add(`clicking the link to ${report.navigation.to} did nothing: the visitor stayed on this page (the next page's data didn't load)`, true);
    if (report.navigation.errorScreen) add(`${after}: ${CRASH}`, true);
    for (const e of report.navigation.scriptErrors) add(`${after}: script error: ${short(e)}`, true);
  }
  for (const form of report.forms ?? []) {
    const problem = formProblem(form);
    if (problem) add(problem, form.outcome !== "sent" && form.outcome !== "couldnt-fill");
  }
  return out;
}

const FIX =
  "Fix: send these exact problems to the Website Builder. Like a live site, the preview only runs the site's own code: no eval() or new Function(), no scripts loaded from other sites, fetch() only to the site's own address (forms post to __BABA_FORM_ENDPOINT__ with a normal form submit), and no iframes; anything that reads the browser's storage or the address must also work when it's empty. Then rebuild both zips, have the QA Reviewer check again, and publish again with the same site_id.";

/** The report Baba gets after publishing. ok: nothing to fix; broken: visitors can't use the site; checked: the browser really opened it. */
export function describeLiveCheck(siteUrl: string, reports: PageReport[] | null, reason?: string) {
  if (!reports) {
    return {
      ok: true,
      broken: false,
      checked: false,
      text: `Baba couldn't check the real link in a browser this time (${reason ?? "unknown reason"}). The QA Reviewer's checks still apply.`,
      reasons: [] as string[],
    };
  }
  const pages = new Set(reports.map((r) => r.path)).size;
  const devices = [...new Set(reports.map((r) => r.device))];
  const where = devices.length > 1 ? "on a laptop and phone screen" : `on a ${devices[0] ?? "laptop"} screen`;
  const clicked = reports.some((r) => r.navigation) ? ", and clicked a link between pages" : "";
  const sent = reports.reduce((n, r) => n + (r.forms ?? []).filter((f) => f.outcome !== "couldnt-fill" && f.outcome !== "not-connected" && f.outcome !== "outside").length, 0);
  const forms = sent ? `, and sent a test message through ${sent} form${sent === 1 ? "" : "s"} (deleted straight away; nobody was notified)` : "";
  const checked = `Baba's server opened ${pages} page${pages === 1 ? "" : "s"} of the real link in a browser ${where}, like a visitor, waited for each to finish loading${clicked}${forms}`;

  // The same problem on the laptop and the phone is listed once
  const lines = new Map<string, { on: Set<string>; blocking: boolean }>();
  const pageData = new Set<string>();
  for (const report of reports) {
    for (const r of report.failedRequests) {
      const url = pageDataUrl(r);
      if (url) pageData.add(url.startsWith(siteUrl) ? url.slice(siteUrl.length) || "/" : url);
    }
    for (const problem of problemsOf(report, siteUrl)) {
      const key = `${report.path}: ${problem.text}`;
      if (!lines.has(key)) lines.set(key, { on: new Set(), blocking: problem.blocking });
      lines.get(key)!.on.add(report.device);
    }
  }
  if (pageData.size) {
    const example = [...pageData].find((p) => p.includes("__next.")) ?? [...pageData][0];
    const key = `the site's Next.js page data is missing (${pageData.size} file${pageData.size === 1 ? "" : "s"}, e.g. ${example}): links still work, but each one reloads the whole page. The zip left out the .txt files Next.js made; zip the whole out/ folder (every file in it) and publish again`;
    lines.set(key, { on: new Set(devices), blocking: false });
  }
  if (!lines.size) return { ok: true, broken: false, checked: true, text: `Checked the real link: ${checked}: no errors.`, reasons: [] as string[] };

  // What makes the site broken comes first: it's what Baba must fix, and what Admin → Errors shows
  const ordered = [...lines].sort(([, a], [, b]) => Number(b.blocking) - Number(a.blocking));
  const lineOf = ([line, { on }]: (typeof ordered)[number]) => `- ${line}${on.size === 1 && devices.length > 1 ? ` (${[...on][0]})` : ""}`;
  const reasons = ordered.filter(([, p]) => p.blocking).map(lineOf);
  const listed = ordered.slice(0, MAX_LINES).map(lineOf);
  if (lines.size > MAX_LINES) listed.push(`- ...and ${lines.size - MAX_LINES} more`);
  const broken = reports.some((r) => blocking(r, siteUrl));
  const head = broken
    ? `NOT WORKING: ${checked}, and the site breaks for visitors. Don't give this link to the user yet.`
    : `Checked the real link: ${checked}. It works, but fix these before you share it:`;
  const tail = broken
    ? `${FIX} Share the link only once this check passes. If the same problem is still there after one rebuild, it may be in Baba's publishing rather than the site: stop, tell the user plainly that the preview isn't working yet and what was tried, and don't share the link.`
    : FIX;
  return { ok: false, broken, checked: true, text: [head, ...listed, tail].join("\n"), reasons };
}

/** Baba's reply from site_publish_preview: where the site is, the check of its real link, and what to do next. */
export function previewReply(site: { name: string; version: number; fileCount: number; url: string; siteId: string }, check: { broken: boolean; text: string }) {
  const lines = [`Published "${site.name}" version ${site.version} (${site.fileCount} files).`, `Preview link: ${site.url}`, `site_id: ${site.siteId}`, check.text];
  if (!check.broken) lines.push("Share this link with the user. It works for 30 days after the last update; the user can manage versions on the Websites page.");
  lines.push("For changes, rebuild and publish again with this site_id (or the same zip name): the same link then shows the new version.");
  return { text: lines.join("\n"), isError: check.broken };
}
