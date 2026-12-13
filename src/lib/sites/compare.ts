import "server-only";
import { createHash } from "node:crypto";
import type { AppContext } from "@/lib/data/context";
import { chromiumPath, oneAtATime, publicHost } from "@/lib/site-import/render";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { loadVersionFiles, type SiteFile } from "./sites";
import { compareFileLists, isTextPath, lineDiff, looksMinified, pageFiles, summarizeComparison, type FileChanges, type LineDiff } from "./version-diff";

/**
 * "Compare versions" on the website page: what changed between two saved versions of a website,
 * file by file and line by line, plus pictures of the same page in both versions side by side.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Line-by-line differences are shown for this many changed files at most. */
const MAX_TEXT_DIFFS = 25;
/** Text files bigger than this are listed but not compared line by line. */
const MAX_TEXT_BYTES = 400_000;

export class CompareError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export type FileDiff = { path: string; diff: LineDiff | null; note: string | null };
export type Comparison = {
  from: number;
  to: number;
  summary: string;
  changes: FileChanges;
  diffs: FileDiff[];
  pages: string[];
  screenshots: boolean;
};

function version(raw: unknown) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 1_000_000 ? n : null;
}

/** Checks the website is this workspace's and both versions exist. */
async function check(ctx: AppContext, siteId: string, fromRaw: unknown, toRaw: unknown) {
  if (!UUID.test(siteId)) throw new CompareError("Website not found.", 404);
  const from = version(fromRaw);
  const to = version(toRaw);
  if (!from || !to) throw new CompareError("Choose two versions to compare.");
  if (from === to) throw new CompareError("Choose two different versions.");
  const db = getSupabaseAdmin();
  const { data: site } = await db.from("sites").select("id").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!site) throw new CompareError("Website not found.", 404);
  const { data: rows } = await db.from("site_versions").select("version").eq("site_id", siteId).in("version", [from, to]);
  const found = new Set((rows ?? []).map((r) => r.version));
  for (const v of [from, to]) if (!found.has(v)) throw new CompareError(`Version ${v} wasn't found.`, 404);
  return { from, to };
}

const fingerprint = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const decoder = new TextDecoder();

export function diffVersions(older: SiteFile[], newer: SiteFile[]): Omit<Comparison, "from" | "to" | "screenshots"> {
  const before = new Map(older.map((f) => [f.path, f]));
  const after = new Map(newer.map((f) => [f.path, f]));
  const changes = compareFileLists(new Map(older.map((f) => [f.path, fingerprint(f.bytes)])), new Map(newer.map((f) => [f.path, fingerprint(f.bytes)])));
  // Pages first, then other text, then pictures and other files
  const order = (p: string) => (/\.html?$/i.test(p) ? 0 : isTextPath(p) ? 1 : 2);
  const diffs = [...changes.changed]
    .sort((a, b) => order(a) - order(b))
    .map((path, i): FileDiff => {
      const a = before.get(path)!.bytes;
      const b = after.get(path)!.bytes;
      if (!isTextPath(path)) return { path, diff: null, note: `Not a text file (${size(a.length)} → ${size(b.length)}).` };
      if (i >= MAX_TEXT_DIFFS) return { path, diff: null, note: "Too many changed files to show them all." };
      if (a.length > MAX_TEXT_BYTES || b.length > MAX_TEXT_BYTES) return { path, diff: null, note: "Too big to compare line by line." };
      const oldText = decoder.decode(a);
      const newText = decoder.decode(b);
      const diff = lineDiff(oldText, newText, { splitLong: looksMinified(oldText) || looksMinified(newText) });
      return { path, diff: diff.tooBig ? null : diff, note: diff.tooBig ? "Too many differences to show line by line." : null };
    });
  return {
    summary: summarizeComparison(changes),
    changes,
    diffs,
    pages: pageFiles(
      older.map((f) => f.path),
      newer.map((f) => f.path),
    ),
  };
}

function size(bytes: number) {
  return bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export async function compareVersions(ctx: AppContext, siteId: string, fromRaw: unknown, toRaw: unknown): Promise<Comparison> {
  const { from, to } = await check(ctx, siteId, fromRaw, toRaw);
  const [older, newer] = await Promise.all([loadVersionFiles(siteId, from), loadVersionFiles(siteId, to)]);
  return { from, to, ...diffVersions(older, newer), screenshots: chromiumPath() !== null };
}

// ---------------------------------------------------------------------------
// Pictures of a page in both versions
// ---------------------------------------------------------------------------

/** The made-up address a version's files are served from inside the browser (never on the network). */
const ORIGIN = "https://version.baba-compare.invalid";
const WIDTH = 1280;
const MAX_HEIGHT = 6000;

export type Shot = { image: string | null; height: number; note: string | null };

async function shoot(files: SiteFile[], path: string): Promise<Shot> {
  if (!files.some((f) => f.path === path)) return { image: null, height: 0, note: "This page isn't in this version." };
  const executablePath = chromiumPath();
  if (!executablePath) return { image: null, height: 0, note: "Pictures aren't available on this server." };
  const byPath = new Map(files.map((f) => [f.path, f]));
  const { default: puppeteer } = await import("puppeteer-core");
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--no-zygote", "--disable-extensions", "--mute-audio", "--hide-scrollbars", "--dns-prefetch-disable", "--disable-features=NetworkPrediction"],
  });
  const timer = setTimeout(() => void browser.close().catch(() => {}), 40_000);
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: WIDTH, height: 900 });
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      void (async () => {
        try {
          const target = new URL(request.url());
          if (target.origin === ORIGIN) {
            let file = decodeURIComponent(target.pathname.replace(/^\/+/, ""));
            if (!file || file.endsWith("/")) file += "index.html";
            const found = byPath.get(file) ?? byPath.get(`${file}/index.html`) ?? byPath.get(`${file}.html`);
            if (!found) return request.respond({ status: 404, contentType: "text/plain", body: "Not found" });
            return request.respond({ status: 200, contentType: found.type, body: Buffer.from(found.bytes) });
          }
          if (target.protocol === "data:" || target.protocol === "blob:") return request.continue();
          // Fonts, pictures and scripts from other public websites (Google Fonts, a CDN) are allowed
          const allowed =
            target.protocol === "https:" &&
            (!target.port || target.port === "443") &&
            !["media", "websocket", "eventsource"].includes(request.resourceType()) &&
            (await publicHost(target.hostname));
          return allowed ? request.continue() : request.abort("blockedbyclient");
        } catch {
          return request.abort("blockedbyclient").catch(() => {});
        }
      })();
    });
    await page.goto(`${ORIGIN}/${path.split("/").map(encodeURIComponent).join("/")}`, { waitUntil: "networkidle2", timeout: 20_000 }).catch(() => null);
    await new Promise((r) => setTimeout(r, 400));
    const fullHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)).catch(() => 900);
    const height = Math.max(300, Math.min(MAX_HEIGHT, fullHeight));
    const image = await page.screenshot({ type: "jpeg", quality: 70, clip: { x: 0, y: 0, width: WIDTH, height }, captureBeyondViewport: true, encoding: "base64" });
    return { image: `data:image/jpeg;base64,${image}`, height, note: fullHeight > MAX_HEIGHT ? "Only the top of this long page is shown." : null };
  } catch (e) {
    console.warn("[compare versions] picture failed", e instanceof Error ? e.message : e);
    return { image: null, height: 0, note: "The picture couldn't be made." };
  } finally {
    clearTimeout(timer);
    await browser.close().catch(() => {});
  }
}

export async function versionScreenshots(ctx: AppContext, siteId: string, fromRaw: unknown, toRaw: unknown, pageRaw: unknown) {
  const { from, to } = await check(ctx, siteId, fromRaw, toRaw);
  const path = typeof pageRaw === "string" ? pageRaw : "";
  if (!/\.html?$/i.test(path) || path.length > 300 || path.split("/").includes("..")) throw new CompareError("Choose a page to show.");
  if (!chromiumPath()) throw new CompareError("Pictures aren't available on this server.", 501);
  const [older, newer] = await Promise.all([loadVersionFiles(siteId, from), loadVersionFiles(siteId, to)]);
  // One browser at a time for the whole server
  return oneAtATime(async () => ({ page: path, width: WIDTH, before: await shoot(older, path), after: await shoot(newer, path) }));
}
