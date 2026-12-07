"use client";

/**
 * Something shared into Baba from another app (Android: Share → Baba). The service worker
 * (public/sw.js) keeps it in the "baba-share" cache and opens /ask?share=<id>; Ask Baba reads it
 * here once and it's deleted straight away.
 */

const SHARE_CACHE = "baba-share";
const ID = /^[0-9a-f-]{36}$/i;

export type SharedIntoBaba = { text: string; files: File[] };

export async function readShare(id: string): Promise<SharedIntoBaba | null> {
  if (!ID.test(id) || typeof caches === "undefined") return null;
  try {
    const cache = await caches.open(SHARE_CACHE);
    const metaResponse = await cache.match(`/share-target/${id}/meta`);
    if (!metaResponse) return null;
    const meta = (await metaResponse.json()) as { title?: string; text?: string; url?: string; files?: number };
    const files: File[] = [];
    for (let i = 0; i < Math.min(Number(meta.files) || 0, 5); i++) {
      const response = await cache.match(`/share-target/${id}/file/${i}`);
      if (!response) continue;
      const blob = await response.blob();
      const name = decodeURIComponent(response.headers.get("X-File-Name") ?? `shared-${i + 1}`);
      files.push(new File([blob], name, { type: blob.type || response.headers.get("Content-Type") || "" }));
    }
    // Apps fill these in differently (a link is often in "text"): keep each piece once
    const text = [meta.title, meta.text, meta.url]
      .map((part) => (part ?? "").trim())
      .filter((part, i, all) => part && all.indexOf(part) === i && !all.some((other, j) => j !== i && other.length > part.length && other.includes(part)))
      .join("\n");
    return { text, files };
  } catch {
    return null;
  } finally {
    // Read once: whatever happens, don't keep shared files around
    void caches
      .open(SHARE_CACHE)
      .then(async (cache) => Promise.all((await cache.keys()).map((key) => cache.delete(key))))
      .catch(() => {});
  }
}
