/**
 * Comparing two versions of a Baba website (no database, so unit tests use it directly): which
 * files were added, removed or changed, and line by line what changed in text files.
 */

export type FileChanges = { added: string[]; removed: string[]; changed: string[]; same: number };

/** older/newer: path → a fingerprint of the file's content. */
export function compareFileLists(older: Map<string, string>, newer: Map<string, string>): FileChanges {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  let same = 0;
  for (const [path, hash] of newer) {
    if (!older.has(path)) added.push(path);
    else if (older.get(path) !== hash) changed.push(path);
    else same++;
  }
  for (const path of older.keys()) if (!newer.has(path)) removed.push(path);
  const byName = (a: string, b: string) => a.localeCompare(b);
  return { added: added.sort(byName), removed: removed.sort(byName), changed: changed.sort(byName), same };
}

const TEXT = /\.(html?|css|m?js|cjs|json|svg|txt|md|xml|webmanifest|ts|tsx|jsx|csv|ya?ml)$/i;
export const isTextPath = (path: string) => TEXT.test(path);

/** A "gap" line stands for `count` unchanged lines folded away. */
export type DiffLine = { kind: "same" | "del" | "add" | "gap"; text: string; oldNo?: number; newNo?: number; count?: number };
export type LineDiff = { tooBig: boolean; added: number; removed: number; lines: DiffLine[]; truncated: boolean };

const CONTEXT = 3;
/** Largest middle part (after the same start and end are skipped) compared line by line. */
const MAX_CELLS = 4_000_000;
const MAX_OUTPUT = 600;

function split(text: string, splitLong: boolean) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (!splitLong) return lines;
  // Minified CSS, JavaScript or HTML: one rule or tag per line, so a change shows up on its own
  return lines.flatMap((line) => line.split(/(?<=[}>;])/).filter((part) => part.length > 0));
}

/** Line-by-line differences, with 3 lines around each change and the rest folded away. */
export function lineDiff(oldText: string, newText: string, options: { splitLong?: boolean } = {}): LineDiff {
  const a = split(oldText, Boolean(options.splitLong));
  const b = split(newText, Boolean(options.splitLong));
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if ((n + 1) * (m + 1) > MAX_CELLS) return { tooBig: true, added: 0, removed: 0, lines: [], truncated: false };

  // Longest common subsequence of the middle part
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[start + i] === b[start + j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const all: { kind: "same" | "del" | "add"; text: string; oldNo?: number; newNo?: number }[] = [];
  for (let k = 0; k < start; k++) all.push({ kind: "same", text: a[k], oldNo: k + 1, newNo: k + 1 });
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      all.push({ kind: "same", text: a[start + i], oldNo: start + i + 1, newNo: start + j + 1 });
      i++;
      j++;
    } else if (i < n && (j >= m || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      // Removed lines are shown before the lines that replace them
      all.push({ kind: "del", text: a[start + i], oldNo: start + i + 1 });
      i++;
    } else {
      all.push({ kind: "add", text: b[start + j], newNo: start + j + 1 });
      j++;
    }
  }
  for (let k = 0; k < a.length - endA; k++) all.push({ kind: "same", text: a[endA + k], oldNo: endA + k + 1, newNo: endB + k + 1 });

  const added = all.filter((l) => l.kind === "add").length;
  const removed = all.filter((l) => l.kind === "del").length;
  if (!added && !removed) return { tooBig: false, added, removed, lines: [], truncated: false };

  // Keep changes and the 3 lines around them; fold the rest
  const keep = new Uint8Array(all.length);
  all.forEach((l, k) => {
    if (l.kind === "same") return;
    for (let x = Math.max(0, k - CONTEXT); x <= Math.min(all.length - 1, k + CONTEXT); x++) keep[x] = 1;
  });
  const lines: DiffLine[] = [];
  let folded = 0;
  for (let k = 0; k < all.length; k++) {
    if (keep[k]) {
      if (folded) lines.push({ kind: "gap", text: `${folded} unchanged line${folded === 1 ? "" : "s"}`, count: folded });
      folded = 0;
      lines.push(all[k]);
    } else folded++;
  }
  if (folded) lines.push({ kind: "gap", text: `${folded} unchanged line${folded === 1 ? "" : "s"}`, count: folded });
  const truncated = lines.length > MAX_OUTPUT;
  return { tooBig: false, added, removed, lines: truncated ? lines.slice(0, MAX_OUTPUT) : lines, truncated };
}

/** True for text that's mostly a few very long lines (minified), where splitting helps. */
export function looksMinified(text: string) {
  const lines = text.split("\n");
  return text.length > 2000 && text.length / lines.length > 300;
}

/** Web pages in either version that can be shown side by side, the home page first. */
export function pageFiles(older: string[], newer: string[]) {
  const pages = [...new Set([...newer, ...older])].filter((p) => /\.html?$/i.test(p));
  const rank = (p: string) => (p === "index.html" ? 0 : p.endsWith("/index.html") ? 2 : 1);
  return pages.sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
}

export function summarizeComparison(c: FileChanges) {
  if (!c.added.length && !c.removed.length && !c.changed.length) return "No differences: every file is the same.";
  const parts = [
    ...(c.changed.length ? [`${c.changed.length} file${c.changed.length === 1 ? "" : "s"} changed`] : []),
    ...(c.added.length ? [`${c.added.length} added`] : []),
    ...(c.removed.length ? [`${c.removed.length} removed`] : []),
    ...(c.same ? [`${c.same} the same`] : []),
  ];
  return `${parts.join(", ")}.`;
}
