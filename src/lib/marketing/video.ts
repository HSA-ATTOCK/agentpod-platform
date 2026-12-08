/**
 * The home page's demo video: a YouTube, Vimeo or Loom link (shown in their player), or a direct
 * https link to an .mp4 or .webm file (shown in the browser's own player). Anything else is refused,
 * so only these players can ever be embedded on the public page.
 * No "server-only" import: the unit tests and the admin form use this file directly.
 */

export type VideoEmbed = { kind: "iframe"; src: string; provider: "youtube" | "vimeo" | "loom" } | { kind: "file"; src: string };

export function videoEmbed(raw: string | null | undefined): VideoEmbed | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.replace(/^www\.|^m\./, "");
  const id = (value: string | null | undefined) => (value && /^[\w-]{6,64}$/.test(value) ? value : null);

  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const v = id(url.searchParams.get("v")) ?? id(url.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]+)/)?.[1]);
    return v ? { kind: "iframe", provider: "youtube", src: `https://www.youtube-nocookie.com/embed/${v}?rel=0` } : null;
  }
  if (host === "youtu.be") {
    const v = id(url.pathname.slice(1));
    return v ? { kind: "iframe", provider: "youtube", src: `https://www.youtube-nocookie.com/embed/${v}?rel=0` } : null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const v = url.pathname.match(/(?:^|\/)(\d{6,12})(?:\/|$)/)?.[1];
    return v ? { kind: "iframe", provider: "vimeo", src: `https://player.vimeo.com/video/${v}?dnt=1` } : null;
  }
  if (host === "loom.com") {
    const v = id(url.pathname.match(/^\/(?:share|embed)\/([\w-]+)/)?.[1]);
    return v ? { kind: "iframe", provider: "loom", src: `https://www.loom.com/embed/${v}` } : null;
  }
  if (/\.(mp4|webm)$/i.test(url.pathname)) return { kind: "file", src: url.toString() };
  return null;
}
