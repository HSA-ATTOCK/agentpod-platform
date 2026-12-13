import "server-only";
import { randomBytes } from "node:crypto";
import { unzipSync } from "fflate";
import { findSessionFile, getClaude } from "@/lib/baba/server";
import type { AppContext } from "@/lib/data/context";
import { serverOrigin } from "@/lib/origin";
import { audit } from "@/lib/platform/account";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { awsPreviewUrl, isAwsPreviewConfigured, removeAwsPreview, uploadAwsPreview, waitForPreviewRefresh } from "./aws-preview";
import { checkLiveSite, type FormTest } from "./live-check";
import { recordLinkCheck } from "./link-watch";
import { siteCheckToken } from "./site-check-token";
import { missingBasePath, missingPageData } from "./placeholders";

/**
 * Website previews (PRD §9): the Website Builder zips a static site into the session's
 * outputs; we unpack it, keep every version in the private "sites" bucket, and serve the
 * current version at /preview/<random-slug>/ (see src/app/preview). Previews are isolated
 * from the app: they're served with a sandboxing Content-Security-Policy, so the site's
 * scripts can't read the app's cookies or data.
 */

const BUCKET = "sites";
const MAX_FILES = 400;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

export const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  pdf: "application/pdf",
  webmanifest: "application/manifest+json",
};

export const contentTypeFor = (path: string) => CONTENT_TYPES[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;

/** The preview link: on AWS when it's set up (see ./aws-preview), otherwise on Baba's own address. */
export const previewUrl = (slug: string) => (isAwsPreviewConfigured() ? awsPreviewUrl(slug) : `${serverOrigin()}/preview/${slug}`);

/** The stored files of one version (for re-publishing it). */
export async function loadVersionFiles(siteId: string, version: number) {
  const db = getSupabaseAdmin();
  const { data: v } = await db.from("site_versions").select("files").eq("site_id", siteId).eq("version", version).maybeSingle();
  if (!v) throw new Error("That version wasn't found.");
  const files: SiteFile[] = [];
  for (const path of (v.files as string[]) ?? []) {
    const { data } = await db.storage.from(BUCKET).download(`${siteId}/v${version}/${path}`);
    if (!data) throw new Error(`File ${path} is missing from version ${version}.`);
    files.push({ path, bytes: new Uint8Array(await data.arrayBuffer()), type: contentTypeFor(path) ?? "application/octet-stream" });
  }
  return files;
}

/** Safe relative path inside the site, or null. */
function cleanPath(raw: string) {
  const path = raw.replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!path || path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "") || path.includes("\0")) return null;
  if (path.startsWith("__MACOSX/") || path.split("/").pop()!.startsWith(".")) return null;
  return path;
}

export type SiteFile = { path: string; bytes: Uint8Array; type: string };

export function unpack(zip: Uint8Array): SiteFile[] {
  let entries: Record<string, Uint8Array>;
  // Limits are checked on the sizes the zip declares, BEFORE anything is decompressed (zip bombs);
  // fflate never inflates an entry beyond its declared size
  let declaredTotal = 0;
  let declaredCount = 0;
  try {
    entries = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith("/")) return false;
        if (++declaredCount > MAX_FILES * 2) throw new Error("too many files");
        if (f.originalSize > MAX_FILE_BYTES) return false;
        declaredTotal += f.originalSize;
        if (declaredTotal > MAX_TOTAL_BYTES) throw new Error("too large");
        return true;
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (reason === "too large") throw new Error("The site is too large for a preview (max 25 MB).");
    if (reason === "too many files") throw new Error(`The site has too many files (max ${MAX_FILES}).`);
    throw new Error("The zip file couldn't be opened.");
  }
  let files = Object.entries(entries)
    .map(([name, bytes]) => ({ path: cleanPath(name), bytes }))
    .filter((f): f is { path: string; bytes: Uint8Array } => f.path !== null);
  // A zip with everything inside one folder: use that folder as the site root
  if (!files.some((f) => f.path === "index.html")) {
    const roots = new Set(files.map((f) => f.path.split("/")[0]));
    if (roots.size === 1) {
      const root = [...roots][0];
      if (files.some((f) => f.path === `${root}/index.html`)) files = files.map((f) => ({ ...f, path: f.path.slice(root.length + 1) }));
    }
  }
  const index = files.find((f) => f.path === "index.html");
  if (!index) throw new Error("The site has no index.html at the top of the zip. For a Next.js site, zip the contents of the out/ folder.");
  if (missingBasePath(new TextDecoder().decode(index.bytes))) {
    throw new Error('This site was built without the preview base path, so its pages would load without styles or scripts. Next.js: set basePath: "/__baba_base__" in next.config, build again and zip the new out/ folder. Expo: set experiments.baseUrl to "/__baba_base__" in app.json, export again and zip the new dist/ folder.');
  }
  const decoder = new TextDecoder();
  const pages = files.filter((f) => /\.html?$/i.test(f.path)).map((f) => ({ path: f.path, html: decoder.decode(f.bytes) }));
  const noData = missingPageData(pages, files.map((f) => f.path));
  if (noData.length) {
    throw new Error(
      `This Next.js site's zip is missing its page data: the .txt files Next.js writes next to each page (${noData.slice(0, 3).join(", ")}${noData.length > 3 ? `, and ${noData.length - 3} more` : ""}). Without them every link reloads the whole page. Zip the whole out/ folder with every file in it, from the project folder: rm -f /mnt/session/outputs/<name>-site.zip && (cd out && zip -qr /mnt/session/outputs/<name>-site.zip .), check with unzip -l that the .txt files are there, and publish again.`,
    );
  }
  if (files.length > MAX_FILES) throw new Error(`The site has too many files (max ${MAX_FILES}).`);
  const total = files.reduce((s, f) => s + f.bytes.byteLength, 0);
  if (total > MAX_TOTAL_BYTES) throw new Error("The site is too large for a preview (max 25 MB).");
  const result: SiteFile[] = [];
  for (const f of files) {
    const type = contentTypeFor(f.path);
    if (type) result.push({ ...f, type }); // skip unknown file types (e.g. server code)
  }
  return result;
}

export type PublishInput = { zipName: string; siteName?: string; siteId?: string; note?: string };

/** The site_publish_preview tool. */
export async function publishSitePreview(ctx: AppContext, scope: { sessionId: string; conversationId: string }, input: PublishInput) {
  const db = getSupabaseAdmin();
  const zipName = input.zipName.split("/").pop()!.trim();
  if (!zipName.toLowerCase().endsWith(".zip")) throw new Error("Give the zip file name from /mnt/session/outputs/, e.g. acme-site.zip.");

  // The zip the agents saved in this conversation's outputs
  const claude = getClaude();
  const { file: zipFile, files } = await findSessionFile(scope.sessionId, zipName);
  if (!zipFile) {
    const names = [...new Set(files.map((f) => f.filename))];
    throw new Error(`No file called "${zipName}" in this conversation's outputs. Files there: ${names.join(", ") || "none yet"}.`);
  }
  const download = await claude.beta.files.download(zipFile.id);
  const siteFiles = unpack(new Uint8Array(await download.arrayBuffer()));

  // Existing site (a new version) or a new one
  let site: { id: string; slug: string; name: string } | null = null;
  if (input.siteId) {
    const { data } = await db.from("sites").select("id, slug, name").eq("id", input.siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
    if (!data) throw new Error("That site wasn't found in this workspace. Leave site_id out to create a new preview.");
    site = data;
  } else {
    // Same conversation + same zip name (or same site name) = same site, so the link stays the same
    const names = [...new Set([input.siteName, zipName.replace(/(-site)?\.zip$/i, "")].filter((n): n is string => Boolean(n)).map((n) => n.slice(0, 100)))];
    const { data } = await db
      .from("sites")
      .select("id, slug, name")
      .eq("workspace_id", ctx.workspace.id)
      .eq("conversation_id", scope.conversationId)
      .in("name", names)
      .order("created_at", { ascending: false })
      .limit(1);
    site = data?.[0] ?? null;
  }
  if (!site) {
    const max = ctx.workspace.limits.maxPreviews;
    if (max !== null) {
      const { count } = await db.from("sites").select("id", { count: "exact", head: true }).eq("workspace_id", ctx.workspace.id).neq("status", "disabled");
      if ((count ?? 0) >= max) throw new Error(`This workspace's plan allows ${max} website preview(s). Delete an old one on the Websites page first.`);
    }
    const { data, error } = await db
      .from("sites")
      .insert({
        workspace_id: ctx.workspace.id,
        conversation_id: scope.conversationId,
        name: (input.siteName || zipName.replace(/(-site)?\.zip$/i, "")).slice(0, 100),
        slug: randomBytes(12).toString("hex"),
        created_by: ctx.user.id,
      })
      .select("id, slug, name")
      .single();
    if (error || !data) throw new Error(`Couldn't create the site: ${error?.message}`);
    site = data;
  }

  const { version, totalBytes, refreshId } = await storeSiteVersion(site, { workspaceId: ctx.workspace.id, userId: ctx.user.id, note: input.note }, siteFiles);
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "site.preview_published",
    targetType: "site",
    targetId: site.id,
    details: { version, files: siteFiles.length, bytes: totalBytes },
  });

  const url = previewUrl(site.slug);
  const paths = siteFiles.map((f) => f.path);
  // Open the real link like a visitor (once CloudFront serves the new version), so a site that only
  // breaks once it's online is caught before anyone is given the link
  const check = await checkLiveSite(url, paths, () => waitForPreviewRefresh(refreshId), formTest(site.slug));
  // The daily check starts from this result (and doesn't open the link again today)
  if (check.checked) await recordLinkCheck({ id: site.id, workspace_id: ctx.workspace.id }, { kind: "preview", url }, check);
  return { url, siteId: site.id, version, files: paths, name: site.name, check };
}

/**
 * Stores a new version of a site (every file, kept for rollback), puts it on the preview address and
 * makes it the current one. Also used by Admin → Self-test. Returns the CloudFront refresh to wait for.
 */
export async function storeSiteVersion(site: { id: string; slug: string }, by: { workspaceId: string; userId: string; note?: string | null }, siteFiles: SiteFile[]) {
  const db = getSupabaseAdmin();
  const { data: last } = await db.from("site_versions").select("version").eq("site_id", site.id).order("version", { ascending: false }).limit(1).maybeSingle();
  const version = (last?.version ?? 0) + 1;

  for (const file of siteFiles) {
    const { error } = await db.storage.from(BUCKET).upload(`${site.id}/v${version}/${file.path}`, file.bytes, { contentType: file.type, upsert: true });
    if (error) throw new Error(`Couldn't store ${file.path}: ${error.message}`);
  }
  const totalBytes = siteFiles.reduce((s, f) => s + f.bytes.byteLength, 0);
  const { error: versionError } = await db.from("site_versions").insert({
    site_id: site.id,
    workspace_id: by.workspaceId,
    version,
    file_count: siteFiles.length,
    total_bytes: totalBytes,
    files: siteFiles.map((f) => f.path) as unknown as Json,
    note: by.note?.slice(0, 500) || null,
    created_by: by.userId,
  });
  if (versionError) throw new Error(`Couldn't save the version: ${versionError.message}`);
  // The same preview link, now showing this version
  let refreshId: string | undefined;
  if (isAwsPreviewConfigured()) {
    try {
      refreshId = await uploadAwsPreview(site.slug, siteFiles);
    } catch (error) {
      console.error("[sites] AWS preview upload failed:", error instanceof Error ? error.message : error);
      throw new Error("The site was saved, but putting it on the preview address failed. Try site_publish_preview again in a minute.");
    }
  }
  await db
    .from("sites")
    .update({ current_version: version, status: "preview", expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString() })
    .eq("id", site.id);
  return { version, totalBytes, refreshId };
}

/** Makes an older version the live one on the preview link (rollback). Returns what checkRestoredSite needs. */
export async function restoreSiteVersion(ctx: AppContext, siteId: string, version: number) {
  const db = getSupabaseAdmin();
  const { data: v } = await db.from("site_versions").select("version").eq("site_id", siteId).eq("workspace_id", ctx.workspace.id).eq("version", version).maybeSingle();
  if (!v) throw new Error("That version wasn't found.");
  const { data: site } = await db.from("sites").select("slug, status").eq("id", siteId).maybeSingle();
  let refreshId: string | undefined;
  if (site && site.status !== "disabled" && isAwsPreviewConfigured()) refreshId = await uploadAwsPreview(site.slug, await loadVersionFiles(siteId, version));
  const { error } = await db.from("sites").update({ current_version: version }).eq("id", siteId).eq("workspace_id", ctx.workspace.id);
  if (error) throw new Error(error.message);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "site.version_restored", targetType: "site", targetId: siteId, details: { version } });
  return { slug: site?.slug ?? null, live: Boolean(site && site.status !== "disabled"), refreshId, workspaceId: ctx.workspace.id };
}

/** The check of the real link after a restore through Baba (the Websites page button doesn't wait for it). */
export async function checkRestoredSite(siteId: string, version: number, restored: { slug: string | null; live: boolean; refreshId?: string; workspaceId: string }) {
  if (!restored.slug || !restored.live) return null;
  const { data: v } = await getSupabaseAdmin().from("site_versions").select("files").eq("site_id", siteId).eq("version", version).maybeSingle();
  const url = previewUrl(restored.slug);
  const check = await checkLiveSite(url, ((v?.files as string[]) ?? []), () => waitForPreviewRefresh(restored.refreshId), formTest(restored.slug));
  if (check.checked) await recordLinkCheck({ id: siteId, workspace_id: restored.workspaceId }, { kind: "preview", url }, check);
  return check;
}

/** Where a site's forms post, and the signed mark for the link check's test messages (deleted at once, nobody told). */
export const formTest = (slug: string): FormTest => ({ endpoint: `${serverOrigin()}/api/forms/${slug}`, token: () => siteCheckToken(slug) });

export async function setSiteStatus(ctx: AppContext, siteId: string, status: "preview" | "disabled") {
  if (isAwsPreviewConfigured()) {
    const { data: site } = await getSupabaseAdmin().from("sites").select("slug, current_version").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
    if (!site) throw new Error("Site not found.");
    if (status === "disabled") await removeAwsPreview(site.slug);
    else if (site.current_version) await uploadAwsPreview(site.slug, await loadVersionFiles(siteId, site.current_version));
  }
  const { error } = await getSupabaseAdmin().from("sites").update({ status }).eq("id", siteId).eq("workspace_id", ctx.workspace.id);
  if (error) throw new Error(error.message);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: status === "disabled" ? "site.disabled" : "site.enabled", targetType: "site", targetId: siteId });
}

/** Takes a site's preview offline and removes its stored files (every version). The records stay. */
export async function removeSiteFiles(site: { id: string; slug: string }) {
  const db = getSupabaseAdmin();
  if (isAwsPreviewConfigured()) await removeAwsPreview(site.slug);
  const { data: versions } = await db.from("site_versions").select("version, files").eq("site_id", site.id);
  for (const v of versions ?? []) {
    const paths = ((v.files as string[]) ?? []).map((p) => `${site.id}/v${v.version}/${p}`);
    for (let i = 0; i < paths.length; i += 100) await db.storage.from(BUCKET).remove(paths.slice(i, i + 100));
  }
}

export async function deleteSite(ctx: AppContext, siteId: string) {
  const db = getSupabaseAdmin();
  const { data: site } = await db.from("sites").select("id, slug").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!site) throw new Error("Site not found.");
  // Remove the stored files (all versions), then the records
  await removeSiteFiles(site);
  await db.from("sites").delete().eq("id", siteId);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "site.deleted", targetType: "site", targetId: siteId });
}

export async function listSitesText(ctx: AppContext) {
  const { data } = await getSupabaseAdmin()
    .from("sites")
    .select("id, name, slug, current_version, status, created_at, site_versions (version, note, created_at)")
    .eq("workspace_id", ctx.workspace.id)
    .order("created_at", { ascending: false })
    .limit(30);
  if (!data?.length) return "No websites yet.";
  return data
    .map((s) => {
      const versions = (s.site_versions ?? []).sort((a, b) => b.version - a.version);
      return `- ${s.name} (site_id ${s.id}) — ${s.status === "disabled" ? "switched off" : previewUrl(s.slug)} — live version ${s.current_version ?? "none"}; versions: ${versions
        .map((v) => `v${v.version}${v.note ? ` (${v.note})` : ""}`)
        .join(", ")}`;
    })
    .join("\n");
}

/** Reads one file of the live version (for the preview route). */
export async function readSiteFile(slug: string, path: string) {
  if (!/^[a-z0-9]{16,40}$/.test(slug) || !isAdminConfigured()) return null;
  const db = getSupabaseAdmin();
  const { data: site } = await db.from("sites").select("id, current_version, status, expires_at").eq("slug", slug).maybeSingle();
  if (!site || site.status === "disabled" || !site.current_version || Date.parse(site.expires_at) < Date.now()) return null;
  const clean = cleanPath(path || "index.html");
  if (!clean) return null;
  const candidates = clean.endsWith("/") ? [`${clean}index.html`] : contentTypeFor(clean) ? [clean] : [`${clean}.html`, `${clean}/index.html`];
  for (const candidate of candidates) {
    const { data } = await db.storage.from(BUCKET).download(`${site.id}/v${site.current_version}/${candidate}`);
    if (data) return { body: data, type: contentTypeFor(candidate) ?? "application/octet-stream" };
  }
  const { data: notFound } = await db.storage.from(BUCKET).download(`${site.id}/v${site.current_version}/404.html`);
  return notFound ? { body: notFound, type: "text/html; charset=utf-8", status: 404 } : null;
}

/** Marks a website form message (an order, a booking) as handled, or as not handled again. */
export async function setSubmissionDone(ctx: AppContext, submissionId: string, done: boolean) {
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) throw new Error("Message not found.");
  const db = getSupabaseAdmin();
  const { data: row } = await db.from("site_form_submissions").select("id, data").eq("id", submissionId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!row) throw new Error("Message not found.");
  const data = { ...(row.data as Record<string, string>) };
  if (done) data._done = new Date().toISOString();
  else delete data._done;
  const { error } = await db.from("site_form_submissions").update({ data: data as unknown as Json }).eq("id", submissionId).eq("workspace_id", ctx.workspace.id);
  if (error) throw new Error(error.message);
}
