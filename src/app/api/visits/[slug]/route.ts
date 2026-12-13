import { recordVisit } from "@/lib/sites/visits";

/** A transparent 1×1 GIF. */
const PIXEL = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (c) => c.charCodeAt(0));

/**
 * GET /api/visits/<slug>?p=<page>&r=<other site> — the visitor counter on websites Baba made (see
 * src/lib/sites/visits-core.ts). Always answers with a tiny image, whatever happened, never cached,
 * and sets no cookies. Like the form address, it keeps working during maintenance.
 */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const url = new URL(request.url);
  await recordVisit(slug, url.searchParams.get("p") ?? "", url.searchParams.get("r") ?? "", request).catch((error) =>
    console.warn("[visits] couldn't count a visit:", error instanceof Error ? error.message : error),
  );
  return new Response(PIXEL, {
    headers: { "Content-Type": "image/gif", "Cache-Control": "no-store, max-age=0", "Cross-Origin-Resource-Policy": "cross-origin", "X-Robots-Tag": "noindex" },
  });
}
