/**
 * The website copy card's words and bar (website_replicate), and how often the copy may send an
 * update. No "server-only": the chat screen uses the same view.
 */
import type { CopyProgress } from "@/types/chat";

type Tone = "info" | "success" | "danger" | "warning";

/** With no news for this long, an unfinished copy shows "No update" instead of seeming to work for ever. */
const STALE_AFTER_MS = 3 * 60_000;

const LABELS: Record<CopyProgress["phase"], { label: string; tone: Tone }> = {
  pages: { label: "Copying pages", tone: "info" },
  files: { label: "Copying styles, fonts and pictures", tone: "info" },
  packing: { label: "Packing the copy", tone: "info" },
  done: { label: "Copied", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function clock(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const share = (done: number, of: number) => (of > 0 ? Math.min(1, Math.max(0, done / of)) : 0);

export function copyProgressView(p: CopyProgress, now: number) {
  const finished = p.phase === "done" || p.phase === "failed";
  const stale = !finished && now - p.updatedAt > STALE_AFTER_MS;
  const badge = stale ? { label: "No update", tone: "warning" as Tone } : LABELS[p.phase];
  const percent =
    p.phase === "failed"
      ? null
      : p.phase === "done"
        ? 100
        : p.phase === "packing"
          ? 97
          : p.phase === "files"
            ? Math.round(70 + 25 * share(p.files, p.filesTotal))
            : Math.round(70 * share(p.pages, p.maxPages));
  const lines: string[] = [];
  if (p.phase === "done") {
    lines.push(`${plural(p.pages, "page")}, ${plural(p.files, "file")} copied from ${p.site}.`);
    if (p.missing) lines.push(`${plural(p.missing, "file")} couldn't be copied and keep their real address.`);
  } else if (p.phase === "failed") {
    lines.push(p.message || `The copy of ${p.site} stopped.`);
  } else {
    lines.push(`${p.pages} of up to ${plural(p.maxPages, "page")}${p.phase === "files" ? ` · ${p.files} of ${plural(p.filesTotal, "file")}` : p.filesTotal ? ` · ${plural(p.filesTotal, "file")} found` : ""}`);
    if (p.current && p.phase === "pages") lines.push(`Now: ${p.current}`);
    if (stale) lines.push("No news from the copy for a few minutes; Baba will say when it's done.");
  }
  return { badge, percent, lines, finished, elapsed: clock((finished ? p.updatedAt : now) - p.startedAt) };
}

/** True when an update should be sent: always for a new phase, otherwise at most every `minMs`. */
export function progressGate(minMs: number) {
  let lastPhase: string | null = null;
  let lastAt = -Infinity;
  return (phase: string, now: number) => {
    if (phase !== lastPhase || now - lastAt >= minMs) {
      lastPhase = phase;
      lastAt = now;
      return true;
    }
    return false;
  };
}
