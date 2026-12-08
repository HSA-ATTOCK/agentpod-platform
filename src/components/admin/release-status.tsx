import { CircleAlert, CircleCheck, ExternalLink, GitBranch, Info } from "lucide-react";
import Link from "next/link";
import { LocalTime } from "@/components/ui/local-time";
import { liveRelease, releaseGap, releaseLinks } from "@/lib/platform/release";

const linkClasses = "inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-2 hover:underline";

/** Admin → System health: the version that's running, and the updates on its branch that aren't live yet. */
export async function ReleaseStatus() {
  const release = liveRelease();
  const links = releaseLinks(release);
  const gap = await releaseGap();
  const behind = gap.ok ? gap.behind : 0;

  return (
    <div className="space-y-4 rounded-card border border-border bg-surface p-4">
      <dl className="grid gap-3 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-subtle">Running version</dt>
          <dd className="mt-0.5 font-mono text-sm text-foreground">
            {release.version ? (
              links?.commit ? (
                <a href={links.commit} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">
                  {release.version}
                </a>
              ) : (
                release.version
              )
            ) : (
              "unknown (not built by the deploy workflow)"
            )}
          </dd>
        </div>
        <div>
          <dt className="text-subtle">Branch</dt>
          <dd className="mt-0.5 flex items-center gap-1 text-sm text-foreground">
            <GitBranch aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
            <span className="min-w-0 break-all">{release.branch ?? "not recorded"}</span>
          </dd>
        </div>
        <div>
          <dt className="text-subtle">Built</dt>
          <dd className="mt-0.5 text-sm text-foreground">{release.builtAt ? <LocalTime iso={release.builtAt} /> : "not recorded"}</dd>
        </div>
      </dl>

      {!gap.ok ? (
        <p role="status" className="flex items-start gap-2 text-xs text-muted">
          <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>Couldn&apos;t compare with GitHub: {gap.reason}</span>
        </p>
      ) : behind === 0 ? (
        <p role="status" className="flex items-start gap-2 text-sm text-success">
          <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>Up to date: everything on {release.branch} is live.{gap.extra > 0 ? ` (Live also has ${gap.extra} update${gap.extra === 1 ? "" : "s"} that aren't on this branch.)` : ""}</span>
        </p>
      ) : (
        <div className="space-y-3">
          <p role="status" className="flex items-start gap-2 text-sm font-medium text-warning">
            <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
              {behind} update{behind === 1 ? "" : "s"} on {release.branch} {behind === 1 ? "isn't" : "aren't"} live yet.
            </span>
          </p>
          <ul className="divide-y divide-border overflow-hidden rounded-control border border-border">
            {gap.commits.map((c) => (
              <li key={c.sha} className="flex flex-col gap-0.5 px-3 py-2 text-xs sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                <a href={c.url} target="_blank" rel="noopener noreferrer" className="min-w-0 break-words text-foreground underline-offset-2 hover:underline sm:flex-1">
                  {c.message || c.sha}
                </a>
                <span className="shrink-0 text-subtle">
                  <span className="font-mono">{c.sha.slice(0, 7)}</span>
                  {c.author ? ` · ${c.author}` : ""}
                  {c.date ? (
                    <>
                      {" · "}
                      <LocalTime iso={c.date} format="date" />
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          {behind > gap.commits.length && <p className="text-xs text-subtle">And {behind - gap.commits.length} older.</p>}
        </div>
      )}

      {links && (
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          <a href={links.deploy} target="_blank" rel="noopener noreferrer" className={linkClasses}>
            {behind > 0 ? "Deploy now (GitHub Actions)" : "Deploy workflow"} <ExternalLink aria-hidden="true" className="size-3" />
          </a>
          {gap.ok && behind > 0 && (
            <a href={gap.compareUrl} target="_blank" rel="noopener noreferrer" className={linkClasses}>
              All changes <ExternalLink aria-hidden="true" className="size-3" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/** Admin overview: a short notice when updates aren't live yet (nothing otherwise). */
export async function ReleaseBanner() {
  const gap = await releaseGap();
  if (!gap.ok || gap.behind === 0) return null;
  const release = liveRelease();
  return (
    <Link
      href="/admin/health"
      className="flex items-start gap-2.5 rounded-control border border-warning/30 bg-warning/10 p-3.5 text-xs leading-relaxed text-warning transition-colors hover:bg-warning/15"
    >
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        <strong>
          {gap.behind} update{gap.behind === 1 ? "" : "s"} on {release.branch} {gap.behind === 1 ? "isn't" : "aren't"} live yet.
        </strong>{" "}
        The newest: &ldquo;{gap.commits[0]?.message}&rdquo;. See System health to deploy.
      </span>
    </Link>
  );
}
