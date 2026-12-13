"use client";

import { GitCompare } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldLabelClasses, selectClasses } from "@/components/ui/input";
import type { Comparison, Shot } from "@/lib/sites/compare";

type Shots = { page: string; width: number; before: Shot; after: Shot };

const LINE_TONE = { same: "", add: "bg-success/15", del: "bg-danger/15", gap: "bg-surface-hover text-subtle italic" } as const;
const SIGN = { same: " ", add: "+", del: "−", gap: "…" } as const;

/**
 * The website page's "Compare versions" card: pick two saved versions and see what changed,
 * file by file and line by line, and a page from both versions side by side with the
 * differences highlighted.
 */
export function CompareVersionsCard({ siteId, versions }: { siteId: string; versions: { version: number; note: string | null }[] }) {
  const [from, setFrom] = useState(String(versions[1]?.version ?? ""));
  const [to, setTo] = useState(String(versions[0]?.version ?? ""));
  const [result, setResult] = useState<Comparison | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState("");
  const [shots, setShots] = useState<Shots | null>(null);
  const [shotsBusy, setShotsBusy] = useState(false);
  const [shotsError, setShotsError] = useState("");
  const ids = useId();

  const label = (v: { version: number; note: string | null }) => `Version ${v.version}${v.note ? ` · ${v.note.slice(0, 40)}` : ""}`;

  async function compare() {
    setBusy(true);
    setError("");
    setResult(null);
    setShots(null);
    setShotsError("");
    try {
      const response = await fetch(`/api/sites/${siteId}/compare?from=${from}&to=${to}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "Those versions couldn't be compared.");
      setResult(data as Comparison);
      setPage((data as Comparison).pages[0] ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Those versions couldn't be compared.");
    } finally {
      setBusy(false);
    }
  }

  async function showPictures() {
    if (!result || !page) return;
    setShotsBusy(true);
    setShotsError("");
    setShots(null);
    try {
      const response = await fetch(`/api/sites/${siteId}/compare?from=${result.from}&to=${result.to}&page=${encodeURIComponent(page)}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "The pictures couldn't be made.");
      setShots(data as Shots);
    } catch (e) {
      setShotsError(e instanceof Error ? e.message : "The pictures couldn't be made.");
    } finally {
      setShotsBusy(false);
    }
  }

  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <GitCompare aria-hidden="true" className="size-4 text-muted" /> Compare versions
        </h2>
        <p className="mt-1 text-xs text-muted">See exactly what changed between two saved versions of this website.</p>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <div>
          <label htmlFor={`${ids}-from`} className={fieldLabelClasses}>
            Older
          </label>
          <select id={`${ids}-from`} className={`${selectClasses} mt-1`} value={from} onChange={(e) => setFrom(e.target.value)}>
            {versions.map((v) => (
              <option key={v.version} value={v.version}>
                {label(v)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${ids}-to`} className={fieldLabelClasses}>
            Newer
          </label>
          <select id={`${ids}-to`} className={`${selectClasses} mt-1`} value={to} onChange={(e) => setTo(e.target.value)}>
            {versions.map((v) => (
              <option key={v.version} value={v.version}>
                {label(v)}
              </option>
            ))}
          </select>
        </div>
        <Button size="sm" onClick={compare} disabled={busy || !from || !to || from === to}>
          {busy ? "Comparing…" : "Compare"}
        </Button>
      </div>
      {from === to && <p className="text-xs text-muted">Choose two different versions.</p>}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {result && (
        <div className="space-y-3" aria-live="polite">
          <p className="text-sm font-medium">
            Version {result.from} → version {result.to}: {result.summary}
          </p>
          {result.changes.added.length > 0 && <FileList title="Added" tone="text-success" paths={result.changes.added} />}
          {result.changes.removed.length > 0 && <FileList title="Removed" tone="text-danger" paths={result.changes.removed} />}
          {result.diffs.map((d) => (
            <details key={d.path} className="rounded-control border border-border" open={result.diffs.length <= 2}>
              <summary className="flex cursor-pointer flex-wrap items-center gap-x-2 px-3 py-2 text-sm">
                <span className="break-all font-mono text-xs">{d.path}</span>
                {d.diff && (
                  <span className="text-xs">
                    <span className="text-success">+{d.diff.added}</span> <span className="text-danger">−{d.diff.removed}</span>
                  </span>
                )}
              </summary>
              {d.note && <p className="px-3 pb-2 text-xs text-muted">{d.note}</p>}
              {d.diff && (
                <div className="max-h-96 overflow-auto border-t border-border font-mono text-[11px] leading-5">
                  {d.diff.lines.map((l, i) => (
                    <div key={i} className={`flex ${LINE_TONE[l.kind]}`}>
                      <span aria-hidden="true" className="w-10 shrink-0 select-none pr-1 text-right text-subtle">
                        {l.kind === "add" ? l.newNo : l.kind === "gap" ? "" : l.oldNo}
                      </span>
                      <span className="w-4 shrink-0 select-none text-center">
                        <span className="sr-only">{l.kind === "add" ? "added" : l.kind === "del" ? "removed" : ""}</span>
                        <span aria-hidden="true">{SIGN[l.kind]}</span>
                      </span>
                      <span className="whitespace-pre-wrap break-all pr-2">{l.text || " "}</span>
                    </div>
                  ))}
                  {d.diff.truncated && <p className="px-3 py-1 text-subtle">Only the first part of the changes is shown.</p>}
                </div>
              )}
            </details>
          ))}
          {result.pages.length > 0 && (
            <div className="space-y-2 border-t border-border pt-3">
              <h3 className="text-sm font-semibold">See a page side by side</h3>
              {result.screenshots ? (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <label htmlFor={`${ids}-page`} className={fieldLabelClasses}>
                      Page
                    </label>
                    <select id={`${ids}-page`} className={`${selectClasses} mt-1`} value={page} onChange={(e) => setPage(e.target.value)}>
                      {result.pages.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button size="sm" variant="secondary" onClick={showPictures} disabled={shotsBusy || !page}>
                    {shotsBusy ? "Making pictures…" : "Show pictures"}
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted">Pictures of the pages aren&apos;t available on this server; the changes above are complete.</p>
              )}
              {shotsError && (
                <p role="alert" className="text-sm text-danger">
                  {shotsError}
                </p>
              )}
              {shots && <SideBySide shots={shots} from={result.from} to={result.to} />}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function FileList({ title, tone, paths }: { title: string; tone: string; paths: string[] }) {
  return (
    <div className="text-sm">
      <span className={`font-medium ${tone}`}>{title}:</span>{" "}
      <span className="break-all font-mono text-xs">
        {paths.slice(0, 30).join(", ")}
        {paths.length > 30 ? ` and ${paths.length - 30} more` : ""}
      </span>
    </div>
  );
}

/** Both pictures, with the parts that differ marked in the newer one (worked out in the browser). */
function SideBySide({ shots, from, to }: { shots: Shots; from: number; to: number }) {
  const [highlight, setHighlight] = useState(true);
  const [overlay, setOverlay] = useState<string | null>(null);
  const [changedShare, setChangedShare] = useState<number | null>(null);
  const id = useId();
  const before = shots.before.image;
  const after = shots.after.image;

  useEffect(() => {
    if (!before || !after) return;
    let cancelled = false;
    const load = (src: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
      });
    void Promise.all([load(before), load(after)])
      .then(([a, b]) => {
        if (cancelled) return;
        const result = pixelDifference(a, b);
        setOverlay(result.overlay);
        setChangedShare(result.share);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [before, after]);

  return (
    <div className="space-y-2">
      {before && after && (
        <label htmlFor={id} className="flex items-center gap-2 text-sm">
          <input id={id} type="checkbox" checked={highlight} onChange={(e) => setHighlight(e.target.checked)} className="size-4 accent-accent" />
          Highlight changes
          {changedShare !== null && <span className="text-xs text-muted">({changedShare === 0 ? "looks the same" : `${Math.max(1, Math.round(changedShare * 100))}% of the page differs`})</span>}
        </label>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Picture title={`Version ${from}`} shot={shots.before} page={shots.page} />
        <Picture title={`Version ${to}`} shot={shots.after} page={shots.page} overlay={highlight ? overlay : null} />
      </div>
    </div>
  );
}

function Picture({ title, shot, page, overlay }: { title: string; shot: Shot; page: string; overlay?: string | null }) {
  return (
    <figure className="space-y-1">
      <figcaption className="text-xs font-semibold text-muted">{title}</figcaption>
      {shot.image ? (
        <div className="relative max-h-[32rem] overflow-auto rounded-control border border-border bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element -- a picture made on the server, sent as a data URL */}
          <img src={shot.image} alt={`${page} in ${title.toLowerCase()}`} className="block w-full" />
          {overlay && (
            // eslint-disable-next-line @next/next/no-img-element -- the highlight drawn in the browser
            <img src={overlay} alt="" aria-hidden="true" className="pointer-events-none absolute left-0 top-0 block w-full" />
          )}
        </div>
      ) : null}
      {shot.note && <p className="text-xs text-muted">{shot.note}</p>}
    </figure>
  );
}

/** Marks in red the parts of `b` that differ from `a`, in blocks so tiny shifts read as areas. */
function pixelDifference(a: HTMLImageElement, b: HTMLImageElement) {
  const width = b.naturalWidth;
  const height = b.naturalHeight;
  const canvas = (w: number, h: number) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  };
  const ca = canvas(width, height);
  const cb = canvas(width, height);
  const xa = ca.getContext("2d", { willReadFrequently: true })!;
  const xb = cb.getContext("2d", { willReadFrequently: true })!;
  xa.fillStyle = "#fff";
  xa.fillRect(0, 0, width, height);
  xa.drawImage(a, 0, 0);
  xb.drawImage(b, 0, 0);
  const pa = xa.getImageData(0, 0, width, height).data;
  const pb = xb.getImageData(0, 0, width, height).data;
  const BLOCK = 8;
  const out = canvas(width, height);
  const xo = out.getContext("2d")!;
  xo.fillStyle = "rgba(239, 68, 68, 0.35)";
  let changed = 0;
  let blocks = 0;
  for (let by = 0; by < height; by += BLOCK) {
    for (let bx = 0; bx < width; bx += BLOCK) {
      blocks++;
      let differs = false;
      for (let y = by; y < Math.min(height, by + BLOCK) && !differs; y += 2) {
        for (let x = bx; x < Math.min(width, bx + BLOCK); x += 2) {
          const i = (y * width + x) * 4;
          // JPEG noise is ignored; real changes differ by much more
          if (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) > 90) {
            differs = true;
            break;
          }
        }
      }
      if (differs) {
        changed++;
        xo.fillRect(bx, by, BLOCK, BLOCK);
      }
    }
  }
  return { overlay: changed ? out.toDataURL("image/png") : null, share: blocks ? changed / blocks : 0 };
}
