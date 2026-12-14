import "server-only";
import { zipSync, type Zippable } from "fflate";
import { getClaude } from "@/lib/baba/server";
import type { AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { rateLimitedShared } from "@/lib/rate-limit";
import { allowedByRobots, isCrawlable, robotsDisallows } from "./extract";
import { checkAddress, get, type Got } from "./import";
import { chromiumPath, oneAtATime, publicHost } from "./render";
import { assetPathFor, finalizeText, formBlockReason, pagePathFor, rewriteCss } from "./replica-core";
import { SNAPSHOT_SCRIPT } from "./replica-page";
import { progressGate } from "./copy-progress";
import type { CopyProgress } from "@/types/chat";

/**
 * "Make an exact copy of this website": opens each page of a public website in a real browser on
 * Baba's server (like a visitor, after its scripts run), saves it as it looked, with every style,
 * font, picture, icon and document it uses, and links them relatively. The result is a plain-HTML
 * website that can be published as it is, plus full-page screenshots of the original (laptop and
 * phone) for checking the copy, in one zip for the agents' sandbox.
 *
 * Safety: same address checks as website import (public addresses only, every request the browser
 * makes is checked), robots.txt respected, limits on pages, files, size and time. Sign-in and
 * payment forms are switched off in the copy so it can never collect real passwords or card details.
 */

const LIMITS = {
  pages: 20,
  maxPages: 60,
  phoneShots: 12,
  timeMs: 6 * 60_000,
  pageMs: 35_000,
  files: 900,
  fileBytes: 15 * 1024 * 1024,
  mediaBytes: 25 * 1024 * 1024,
  siteBytes: 120 * 1024 * 1024,
  shotHeight: 12_000,
  parallel: 6,
};

type Kind = "css" | "file" | "media";
type Snapshot = { html: string; title: string; assets: { url: string; kind: Kind }[]; pages: string[]; forms: { reason: string | null; id: string }[] };

export type ReplicaDeps = {
  executablePath: string;
  allowHost: (host: string) => Promise<boolean>;
  checkStart: (raw: string) => URL;
  fetchFile: (url: string, maxBytes: number, deadline: number) => Promise<Got>;
  /** Live progress for the chat's copy card (at most about once a second, every phase change at once). */
  onProgress?: (progress: CopyProgress) => void;
};

export type Replica =
  | { ok: false; text: string }
  | {
      ok: true;
      origin: string;
      host: string;
      files: Zippable;
      readme: string;
      counts: { pages: number; files: number; missing: number; blockedForms: number; siteBytes: number };
    };

const shotName = (pagePath: string) => pagePath.replace(/\/index\.html$|\.html$/, "").replace(/\//g, "_") || "index";

export async function captureReplica(startRaw: string, input: { maxPages?: number }, deps: ReplicaDeps): Promise<Replica> {
  let start: URL;
  try {
    start = deps.checkStart(/^https?:\/\//i.test(startRaw) ? startRaw : `https://${startRaw}`);
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : "That address can't be read." };
  }
  const maxPages = Math.min(Math.max(Math.trunc(input.maxPages ?? LIMITS.pages), 1), LIMITS.maxPages);
  const deadline = Date.now() + LIMITS.timeMs;
  const startedAt = Date.now();
  const gate = progressGate(1000);
  const progress = { site: start.hostname.replace(/^www\./, ""), pages: 0, maxPages, files: 0, filesTotal: 0 };
  const report = (phase: CopyProgress["phase"], extra: Partial<CopyProgress> = {}) => {
    const now = Date.now();
    if (!deps.onProgress || !gate(phase, now)) return;
    try {
      deps.onProgress({ ...progress, ...extra, phase, startedAt, updatedAt: now });
    } catch {
      /* the card is only for show: never let it stop the copy */
    }
  };
  report("pages");

  let disallows: string[] = [];
  try {
    const robots = await deps.fetchFile(new URL("/robots.txt", start).toString(), 512 * 1024, deadline);
    if (robots.status === 200) disallows = robotsDisallows(new TextDecoder().decode(robots.body));
  } catch {
    /* no robots.txt: everything may be read */
  }

  const { default: puppeteer } = await import("puppeteer-core");
  const browser = await puppeteer.launch({
    executablePath: deps.executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--no-zygote", "--disable-extensions", "--mute-audio", "--hide-scrollbars"],
  });
  const killer = setTimeout(() => void browser.close().catch(() => {}), LIMITS.timeMs + 30_000);

  // Global lists: files and pages found on any page, numbered once
  const assets: { url: string; kind: Kind }[] = [];
  const assetIds = new Map<string, number>();
  const addAsset = (url: string, kind: Kind) => {
    const key = `${kind} ${url}`;
    let id = assetIds.get(key);
    if (id === undefined) {
      id = assets.length;
      assets.push({ url, kind });
      assetIds.set(key, id);
    }
    return id;
  };
  const pageUrls: string[] = [];
  const pageIds = new Map<string, number>();
  const addPage = (url: string) => {
    let id = pageIds.get(url);
    if (id === undefined) {
      id = pageUrls.length;
      pageUrls.push(url);
      pageIds.set(url, id);
    }
    return id;
  };
  const captured = new Map<number, { path: string; html: string; title: string; shots: string[] }>();
  const blocked: { page: string; reason: string }[] = [];
  const notes: string[] = [];
  const files: Zippable = {};
  let origin = start.origin;
  let host = start.hostname.replace(/^www\./, "");

  try {
    const page = await browser.newPage();
    await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36 BabaSiteCopy/1.0");
    await page.setViewport({ width: 1366, height: 900 });
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      void (async () => {
        try {
          const target = new URL(request.url());
          if (target.protocol === "data:" || target.protocol === "blob:") return request.continue();
          const allowed =
            (target.protocol === "https:" || target.protocol === "http:") &&
            !["websocket", "eventsource"].includes(request.resourceType()) &&
            (await deps.allowHost(target.hostname));
          return allowed ? request.continue() : request.abort("blockedbyclient");
        } catch {
          return request.abort("blockedbyclient").catch(() => {});
        }
      })();
    });

    const queue = [addPage(start.toString())];
    const usedPaths = new Set<string>();
    while (queue.length && captured.size < maxPages && Date.now() < deadline - 20_000) {
      const id = queue.shift()!;
      const url = pageUrls[id];
      if (captured.has(id)) continue;
      report("pages", { current: new URL(url).pathname || "/", filesTotal: assets.length });
      const response = await page.goto(url, { waitUntil: "networkidle2", timeout: LIMITS.pageMs }).catch(() => null);
      if (!response || response.status() >= 400) {
        if (captured.size === 0) return { ok: false, text: `The website didn't open (${response ? `status ${response.status()}` : "no answer"}). Check the address.` };
        notes.push(`${url}: didn't open, left out (its links keep the real address).`);
        continue;
      }
      if (captured.size === 0) {
        // The real address after redirects decides what "the same site" means
        const finalUrl = new URL(page.url());
        origin = finalUrl.origin;
        host = finalUrl.hostname.replace(/^www\./, "");
        progress.site = host;
      }
      await page
        .evaluate(async () => {
          for (let y = 0; y < document.body.scrollHeight && y < 40_000; y += 700) {
            window.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, 150));
          }
          window.scrollTo(0, 0);
        })
        .catch(() => {});
      await new Promise((r) => setTimeout(r, 900));

      // Screenshots of the original first, before the page is changed into a copy
      let path = pagePathFor(page.url());
      if (usedPaths.has(path)) path = path.replace(/(\/index)?\.html$/, `-${id}$1.html`);
      usedPaths.add(path);
      const shots: string[] = [];
      const name = shotName(path);
      try {
        const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
        const desktop = await page.screenshot({ type: "jpeg", quality: 70, clip: { x: 0, y: 0, width: 1366, height: Math.min(Math.max(height, 1), LIMITS.shotHeight) }, captureBeyondViewport: true });
        files[`${host}/screenshots/${name}-desktop.jpg`] = new Uint8Array(desktop);
        shots.push(`screenshots/${name}-desktop.jpg`);
        if (captured.size < LIMITS.phoneShots) {
          await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
          await new Promise((r) => setTimeout(r, 700));
          const phoneHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
          const phone = await page.screenshot({ type: "jpeg", quality: 70, clip: { x: 0, y: 0, width: 390, height: Math.min(Math.max(phoneHeight, 1), LIMITS.shotHeight) }, captureBeyondViewport: true });
          files[`${host}/screenshots/${name}-phone.jpg`] = new Uint8Array(phone);
          shots.push(`screenshots/${name}-phone.jpg`);
          await page.setViewport({ width: 1366, height: 900 });
          await new Promise((r) => setTimeout(r, 500));
        }
      } catch (e) {
        notes.push(`${url}: no screenshot (${e instanceof Error ? e.message.slice(0, 80) : "error"}).`);
      }

      const snap = (await page.evaluate(SNAPSHOT_SCRIPT(`(${formBlockReason.toString()})`))) as Snapshot;
      // Number this page's files and links in the global lists
      const localAssets = snap.assets.map((a) => addAsset(a.url, a.kind));
      const localPages = snap.pages.map((p) => {
        const gid = addPage(p);
        if (!captured.has(gid) && !queue.includes(gid) && isCrawlable(p, origin) && allowedByRobots(p, disallows)) queue.push(gid);
        return gid;
      });
      const html = snap.html.replace(/baba-(asset|page):(\d+)/g, (_m, kind: string, n: string) =>
        kind === "asset" ? `baba-asset:${localAssets[Number(n)]}` : `baba-page:${localPages[Number(n)]}`,
      );
      for (const form of snap.forms) if (form.reason) blocked.push({ page: path, reason: form.reason });
      captured.set(id, { path, html, title: snap.title, shots });
      progress.pages = captured.size;
      progress.filesTotal = assets.length;
      report("pages", { current: new URL(url).pathname || "/" });
    }
  } finally {
    clearTimeout(killer);
    await browser.close().catch(() => {});
  }
  if (captured.size === 0) return { ok: false, text: "No page of that website could be copied in the time allowed." };

  // Download every file (style sheets can add more: their fonts, pictures and @imports)
  const saved = new Map<number, string>();
  const usedNames = new Set<string>();
  const cssText = new Map<number, string>();
  let siteBytes = 0;
  let missing = 0;
  for (let done = 0; done < assets.length && done < LIMITS.files; ) {
    progress.files = saved.size;
    progress.filesTotal = assets.length;
    report("files");
    const batch = assets.slice(done, Math.min(assets.length, done + LIMITS.parallel, LIMITS.files)).map((a, i) => ({ ...a, id: done + i }));
    done += batch.length;
    await Promise.all(
      batch.map(async ({ url, kind, id }) => {
        try {
          if (!(await deps.allowHost(new URL(url).hostname))) throw new Error("blocked");
          const got = await deps.fetchFile(url, kind === "media" ? LIMITS.mediaBytes : LIMITS.fileBytes, deadline + 60_000);
          if (got.status >= 400) throw new Error(`status ${got.status}`);
          if (siteBytes + got.body.byteLength > LIMITS.siteBytes) throw new Error("site too large");
          const isCss = kind === "css" || /text\/css/.test(got.type);
          const path = assetPathFor(got.url || url, isCss ? "text/css" : got.type, usedNames);
          siteBytes += got.body.byteLength;
          saved.set(id, path);
          if (isCss) {
            const text = new TextDecoder().decode(got.body);
            cssText.set(id, rewriteCss(text, got.url || url, (ref, refKind) => `baba-asset:${addAsset(ref, refKind)}`));
          } else files[`${host}/site/${path}`] = got.body;
        } catch {
          missing++;
        }
      }),
    );
  }
  progress.files = saved.size;
  progress.filesTotal = Math.min(assets.length, LIMITS.files);
  report("packing", { missing });
  if (assets.length > LIMITS.files) notes.push(`Only the first ${LIMITS.files} of ${assets.length} files were copied; the rest keep their real address.`);

  const targets = {
    asset: (n: number) => saved.get(n) ?? null,
    assetUrl: (n: number) => assets[n]?.url ?? null,
    page: (n: number) => captured.get(n)?.path ?? null,
    pageUrl: (n: number) => pageUrls[n] ?? null,
  };
  const encoder = new TextEncoder();
  for (const [id, text] of cssText) {
    const path = saved.get(id)!;
    files[`${host}/site/${path}`] = encoder.encode(finalizeText(text, path, targets));
  }
  const pageList: { url: string; path: string; title: string; screenshots: string[] }[] = [];
  for (const [id, item] of captured) {
    const out = encoder.encode(finalizeText(item.html, item.path, targets));
    siteBytes += out.byteLength;
    files[`${host}/site/${item.path}`] = out;
    pageList.push({ url: pageUrls[id], path: item.path, title: item.title, screenshots: item.shots });
  }
  const notCopied = pageUrls.filter((_, i) => !captured.has(i) && isCrawlable(pageUrls[i], origin));

  const readme = [
    `# Exact copy of ${origin}`,
    "",
    `Copied ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC: ${captured.size} pages, ${saved.size} files (${(siteBytes / 1024 / 1024).toFixed(1)} MB)${missing ? `, ${missing} files couldn't be copied and keep their real address` : ""}.`,
    "",
    "- `site/` is the website, ready to publish as it is (zip the CONTENTS of site/, index.html at the top). Each page is what a visitor saw after the page's scripts ran; the scripts themselves are removed, so menus that open, sliders and pop-ups are frozen as they first appeared.",
    "- `screenshots/` shows the ORIGINAL pages (laptop 1366 px wide, and phone 390 px for the first pages) to compare the copy against.",
    "- Forms post to Baba's form inbox (`__BABA_FORM_ENDPOINT__` is filled in when published).",
    "",
    "## Pages",
    ...pageList.map((p) => `- ${p.path}: ${p.title || "(no title)"} (${p.url}); original: ${p.screenshots.join(", ") || "no screenshot"}`),
    "",
    ...(blocked.length
      ? [
          "## Forms switched off (never turn these on)",
          ...blocked.map((b) => `- ${b.page}: a ${b.reason} form. It's shown but can't be sent, so the copy can't collect passwords or card details.`),
          "",
        ]
      : []),
    ...(notCopied.length ? ["## Pages not copied (their links keep the real address)", ...notCopied.slice(0, 40).map((u) => `- ${u}`), notCopied.length > 40 ? `- …and ${notCopied.length - 40} more` : "", ""] : []),
    ...(siteBytes > 24 * 1024 * 1024 ? ["## Too big to publish as it is", `site/ is ${(siteBytes / 1024 / 1024).toFixed(1)} MB; previews take up to 25 MB. Make the largest pictures smaller (same size on screen) and leave large videos at their real address.`, ""] : []),
    ...(notes.length ? ["## Notes", ...notes.map((n) => `- ${n}`), ""] : []),
  ].join("\n");
  files[`${host}/README.md`] = encoder.encode(readme);
  files[`${host}/pages.json`] = encoder.encode(JSON.stringify({ origin, pages: pageList, blockedForms: blocked }, null, 2));

  return {
    ok: true,
    origin,
    host,
    files,
    readme,
    counts: { pages: captured.size, files: saved.size, missing, blockedForms: blocked.length, siteBytes },
  };
}

/** The website_replicate tool: copy, zip, hand to the chat's sandbox, record it in the audit log. */
export async function replicateWebsite(
  ctx: AppContext,
  scope: { sessionId: string },
  input: { url: string; maxPages?: number },
  onProgress?: (progress: CopyProgress) => void,
): Promise<{ text: string; isError: boolean }> {
  // The card's last state, so the end (done or failed) can always be shown
  const startedAt = Date.now();
  let last: CopyProgress | null = null;
  const show = (progress: CopyProgress) => {
    last = progress;
    try {
      onProgress?.(progress);
    } catch {
      /* only for show */
    }
  };
  const finish = (phase: "done" | "failed", extra: Partial<CopyProgress>) => {
    const site = last?.site ?? (input.url.replace(/^https?:\/\//i, "").split("/")[0] || input.url).replace(/^www\./, "");
    show({ pages: 0, maxPages: input.maxPages ?? 20, files: 0, filesTotal: 0, ...last, site, current: undefined, ...extra, phase, startedAt: last?.startedAt ?? startedAt, updatedAt: Date.now() });
  };
  try {
    const result = await copyAndHandOver(ctx, scope, input, show);
    if (result.isError) finish("failed", { message: result.text.split("\n")[0].slice(0, 300) });
    else if (result.counts) finish("done", { pages: result.counts.pages, files: result.counts.files, filesTotal: result.counts.files + result.counts.missing, missing: result.counts.missing });
    return { text: result.text, isError: result.isError };
  } catch (error) {
    finish("failed", { message: "The copy stopped because of an error on Baba's server." });
    throw error;
  }
}

async function copyAndHandOver(
  ctx: AppContext,
  scope: { sessionId: string },
  input: { url: string; maxPages?: number },
  onProgress: (progress: CopyProgress) => void,
): Promise<{ text: string; isError: boolean; counts?: { pages: number; files: number; missing: number } }> {
  const executablePath = chromiumPath();
  if (!executablePath) return { text: "Exact website copies need the browser on Baba's server (Chromium), which isn't installed here. Use website_import instead and rebuild the look from its pages.", isError: true };
  const wait = await rateLimitedShared(`site-replica:${ctx.workspace.id}`, 5, 60 * 60_000);
  if (wait) return { text: `Too many website copies in the last hour. Try again in ${Math.ceil(wait / 60)} minutes.`, isError: true };

  const result = await oneAtATime(() => captureReplica(input.url, { maxPages: input.maxPages }, { executablePath, allowHost: publicHost, checkStart: checkAddress, fetchFile: get, onProgress }));
  if (!result.ok) return { text: result.text, isError: true };

  const zip = zipSync(result.files, { level: 6 });
  const claude = getClaude();
  const uploaded = await claude.beta.files.upload({ file: new File([zip], `${result.host}-copy.zip`, { type: "application/zip" }), expires_in_seconds: 30 * 24 * 60 * 60 });
  const mountPath = `/mnt/session/uploads/site-copy/${result.host}-${Date.now().toString(36)}.zip`;
  await claude.beta.sessions.resources.add(scope.sessionId, { type: "file", file_id: uploaded.id, mount_path: mountPath });
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "site.copied",
    targetType: "website",
    targetId: result.origin,
    details: { source: result.origin, pages: result.counts.pages, files: result.counts.files, blocked_forms: result.counts.blockedForms },
  });

  return {
    text: [
      `Copied ${result.origin}: ${result.counts.pages} pages, ${result.counts.files} files${result.counts.missing ? ` (${result.counts.missing} couldn't be copied)` : ""}, ${(result.counts.siteBytes / 1024 / 1024).toFixed(1)} MB${result.counts.blockedForms ? `; ${result.counts.blockedForms} sign-in or payment form(s) switched off` : ""}.`,
      "Unpack it in the shared workspace:",
      `mkdir -p /tmp/baba-work/site-copy && python3 -m zipfile -e ${mountPath} /tmp/baba-work/site-copy/`,
      `The website is /tmp/baba-work/site-copy/${result.host}/site/ (publish its contents as they are); screenshots of the original are in /tmp/baba-work/site-copy/${result.host}/screenshots/.`,
      "",
      result.readme.length > 6000 ? `${result.readme.slice(0, 6000)}\n… (rest in README.md)` : result.readme,
    ].join("\n"),
    isError: false,
    counts: result.counts,
  };
}
