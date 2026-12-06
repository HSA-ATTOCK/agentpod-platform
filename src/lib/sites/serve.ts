import "server-only";
import { awsPreviewUrl, isAwsPreviewConfigured } from "./aws-preview";
import { fillPlaceholders, isTextType, previewHtml } from "./placeholders";
import { serverOrigin } from "@/lib/origin";
import { readSiteFile } from "./sites";

/**
 * GET /preview/<slug>/<path> (and /preview/<slug> for the home page, see ../route.ts) — serves a website preview built by Baba.
 * Anyone with the (unguessable) link can view it, like a share link.
 * The CSP "sandbox" gives the page its own opaque origin, so its scripts can't read
 * this app's cookies or storage and can't call other servers (connect-src 'none').
 * Forms may only post back here (form-action 'self'), to the site's form endpoint.
 * Because previews live on Baba's own address, every page gets a visible "preview" banner
 * so a page imitating a sign-in screen is easy to spot (see docs/SECURITY_GUIDELINES.md).
 */

export const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "sandbox allow-scripts allow-popups allow-modals allow-forms; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'none'; form-action 'self'; frame-ancestors 'self'; base-uri 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "private, max-age=30",
};

export async function servePreview(slug: string, path: string[]) {
  // With AWS set up, previews live there; older links to this address are forwarded
  if (isAwsPreviewConfigured() && /^[a-z0-9]{16,40}$/.test(slug)) {
    return Response.redirect(`${awsPreviewUrl(slug)}${path.length ? `/${path.map(encodeURIComponent).join("/")}` : ""}`, 302);
  }
  const file = await readSiteFile(slug, path.map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return "\u0000"; // invalid encoding: cleanPath refuses it (404)
    }
  }).join("/"));
  if (!file) {
    return new Response("This preview doesn't exist, was switched off or has expired.", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS },
    });
  }
  // The sandboxed page has no origin of its own ("null"), so fonts and module scripts, which the
  // browser fetches in CORS mode, need permission to load. They're public files of a public preview.
  const headers: Record<string, string> = { "Content-Type": file.type, ...SECURITY_HEADERS };
  if (!file.type.startsWith("text/html")) headers["Access-Control-Allow-Origin"] = "*";
  const status = file.status ?? 200;
  if (!isTextType(file.type)) return new Response(file.body, { status, headers });
  // Next.js sites use /__baba_base__ as their base path; forms post to Baba's form endpoint for this site
  const opts = { basePath: `/preview/${slug}`, formEndpoint: `/api/forms/${slug}`, siteUrl: `${serverOrigin()}/preview/${slug}` };
  const text = await file.body.text();
  if (!file.type.startsWith("text/html")) return new Response(fillPlaceholders(text, opts), { status, headers });
  return new Response(previewHtml(text, opts), { status, headers });
}
