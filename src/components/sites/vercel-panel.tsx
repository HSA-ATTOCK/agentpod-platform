"use client";

import { AlertTriangle, CheckCircle2, CircleDashed, ExternalLink, Loader2, RefreshCw, Rocket, RotateCcw, XCircle } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/config/routes";
import type { VercelWebsite, WebsiteDeploy } from "@/lib/integrations/vercel-website";
import type { DeployRow } from "@/lib/sites/website-model";

type Ok = Extract<VercelWebsite, { status: "ok" }>;

const STATE: Record<string, { text: string; tone: "success" | "warning" | "danger" | "info" | "neutral"; Icon: typeof CheckCircle2 }> = {
  READY: { text: "Ready", tone: "success", Icon: CheckCircle2 },
  BUILDING: { text: "Building", tone: "info", Icon: Loader2 },
  QUEUED: { text: "Waiting to build", tone: "info", Icon: CircleDashed },
  INITIALIZING: { text: "Starting", tone: "info", Icon: CircleDashed },
  ERROR: { text: "Failed", tone: "danger", Icon: XCircle },
  BLOCKED: { text: "Blocked", tone: "danger", Icon: XCircle },
  CANCELED: { text: "Cancelled", tone: "neutral", Icon: XCircle },
};
const stateOf = (s: string) => STATE[s] ?? STATE.QUEUED;
const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

type Names = { people: Record<string, string>; chats: Record<string, string> };

/** "Website version 4", "wmet-site-source.zip", "Rebuilt on Vercel", "Made live again". */
function sourceText(baba: { source: DeployRow["source"]; zipName: string | null; siteVersion: number | null }) {
  switch (baba.source) {
    case "site":
      return baba.siteVersion !== null ? `website version ${baba.siteVersion}` : "the website";
    case "zip":
      return baba.zipName ?? "a source zip";
    case "rebuild":
      return "a rebuild of what was live";
    case "rollback":
      return "made live again";
  }
}

function Who({ deploy, names }: { deploy: WebsiteDeploy; names: Names }) {
  const by = deploy.baba?.by ? names.people[deploy.baba.by] : null;
  const chat = deploy.baba?.conversationId ? names.chats[deploy.baba.conversationId] : null;
  return (
    <span className="text-muted">
      {by ? `by ${by}` : deploy.creator ? `by ${deploy.creator} (on Vercel)` : ""}
      {deploy.baba && <> · from {sourceText(deploy.baba)}</>}
      {chat && deploy.baba?.conversationId && (
        <>
          {" "}
          in{" "}
          <Link href={`${routes.ask}?c=${deploy.baba.conversationId}`} className="text-accent hover:underline">
            {chat}
          </Link>
        </>
      )}
    </span>
  );
}

/**
 * A website's Vercel project: live addresses, domains and their DNS, the last deploy, Redeploy and
 * the deploy history with "Make this live" (roll back). Checks Vercel again while a deploy builds.
 */
export function VercelPanel({ project, initial, canManage, names, title }: { project: string; initial: VercelWebsite; canManage: boolean; names: Names; title?: string }) {
  const [data, setData] = useState<VercelWebsite>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const { toast, showToast } = useToast();
  const pollUntil = useRef(0);

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const res = await fetch(`/api/websites/vercel?project=${encodeURIComponent(project)}`, { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as VercelWebsite | { error?: string } | null;
      if (!res.ok || !body || !("status" in body)) throw new Error((body as { error?: string } | null)?.error ?? "Couldn't reach Vercel.");
      setData(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reach Vercel.");
    } finally {
      setChecking(false);
    }
  }, [project]);

  // While something builds, ask again every few seconds (for up to 15 minutes)
  const building = data.status === "ok" && data.building;
  useEffect(() => {
    if (!building) return;
    if (!pollUntil.current || pollUntil.current < Date.now()) pollUntil.current = Date.now() + 15 * 60_000;
    const timer = setInterval(() => {
      if (Date.now() > pollUntil.current || document.visibilityState !== "visible") return;
      void refresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [building, refresh]);
  // Once a build finishes, look once more a few seconds later: Vercel can take a moment to move the
  // live address to it, and the last answer may have been read just before it did
  const wasBuilding = useRef(building);
  useEffect(() => {
    const finished = wasBuilding.current && !building;
    wasBuilding.current = building;
    if (!finished) return;
    const timer = setTimeout(() => void refresh(), 4000);
    return () => clearTimeout(timer);
  }, [building, refresh]);

  async function act(key: string, body: Record<string, unknown>, done: (result: Record<string, unknown>) => string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch("/api/websites/vercel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ project, ...body }) });
      const result = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
      if (!res.ok) throw new Error(result.error ?? "That didn't work.");
      showToast(done(result));
      pollUntil.current = Date.now() + 15 * 60_000;
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  const heading = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <Rocket aria-hidden="true" className="size-4 text-accent" />
          {title ?? "On Vercel"}
        </h2>
        <p className="break-all text-xs text-subtle">Project {project}</p>
      </div>
      <Button size="sm" variant="ghost" onClick={() => void refresh()} loading={checking} aria-label="Check Vercel again">
        <RefreshCw aria-hidden="true" className="size-3.5" /> Check again
      </Button>
    </div>
  );

  if (data.status === "not_connected") {
    return (
      <Card className="space-y-3 p-4">
        {heading}
        <p className="text-sm text-muted">Vercel isn&apos;t connected to this workspace any more, so its live address and deploys can&apos;t be shown.</p>
        <ButtonLink href={routes.integrations} size="sm" variant="secondary">
          Connect Vercel
        </ButtonLink>
      </Card>
    );
  }
  if (data.status === "missing" || data.status === "error") {
    return (
      <Card className="space-y-3 p-4">
        {heading}
        {data.status === "missing" ? (
          <p className="text-sm text-muted">There&apos;s no project called &quot;{project}&quot; on the connected Vercel account any more (it may have been deleted or moved to another team).</p>
        ) : (
          <Alert variant="error">Couldn&apos;t ask Vercel just now: {data.message}</Alert>
        )}
        {error && <Alert variant="error">{error}</Alert>}
      </Card>
    );
  }

  const ok: Ok = data;
  const last = ok.deploys[0];
  const current = ok.deploys.find((d) => d.current);
  const plan = ok.redeploy;

  return (
    <Card className="space-y-4 p-4">
      {toast}
      {heading}
      {error && <Alert variant="error">{error}</Alert>}
      {ok.rolledBack && (
        <Alert variant="warning" title="Rolled back">
          An earlier version is live
          {ok.rolledBack.at ? (
            <>
              {" "}
              (since <LocalTime iso={new Date(ok.rolledBack.at).toISOString()} />)
            </>
          ) : null}
          . Vercel doesn&apos;t make new deploys live by themselves until you redeploy here or make one live again.
        </Alert>
      )}

      <section aria-label="Live addresses" className="space-y-1.5">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-subtle">Live</h3>
        {ok.liveUrls.length ? (
          <ul className="space-y-1">
            {ok.liveUrls.map((url) => (
              <li key={url}>
                <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1.5 break-all text-sm text-accent hover:underline">
                  {host(url)} <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Nothing is live yet.</p>
        )}
      </section>

      {ok.domains.length > 0 && (
        <section aria-label="Domains" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-subtle">Domains</h3>
          <ul className="space-y-2">
            {ok.domains.map((d) => (
              <li key={d.name} className="rounded-control border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="break-all font-medium text-foreground">{d.name}</span>
                  <Badge tone={d.state.tone === "ok" ? "success" : d.state.tone === "waiting" ? "warning" : "neutral"}>{d.state.tone === "ok" ? "DNS working" : d.state.tone === "waiting" ? "DNS not ready" : "Unknown"}</Badge>
                </div>
                <p className="mt-1 text-xs text-muted">{d.state.text}</p>
                {d.records.length > 0 && (
                  <div className="mt-2 space-y-2">
                    <p className="text-xs text-muted">
                      {ok.hostinger
                        ? "Your domain's DNS is at Hostinger, which is connected: Baba can add these for you (it asks first)."
                        : "Add these at the company where you bought the domain, in its DNS settings. It usually works within an hour."}
                    </p>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[20rem] text-left text-xs">
                        <thead className="text-subtle">
                          <tr>
                            <th className="py-1 pr-3 font-medium">Type</th>
                            <th className="py-1 pr-3 font-medium">Name</th>
                            <th className="py-1 font-medium">Value</th>
                          </tr>
                        </thead>
                        <tbody className="font-mono text-foreground">
                          {d.records.map((r) => (
                            <tr key={`${r.type}-${r.name}-${r.value}`} className="border-t border-border">
                              <td className="py-1 pr-3">{r.type}</td>
                              <td className="py-1 pr-3">{r.name}</td>
                              <td className="break-all py-1">
                                {r.value}
                                {r.why === "verify" && <span className="ml-1 font-sans text-subtle">(proves it&apos;s yours)</span>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {ok.hostinger && canManage && (
                      <ButtonLink
                        size="sm"
                        variant="secondary"
                        href={`${routes.ask}?prompt=${encodeURIComponent(`Point ${d.name} at my Vercel project "${project}" using Hostinger, then check the DNS.`)}`}
                      >
                        Ask Baba to set up the DNS
                      </ButtonLink>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Last deploy" className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-subtle">Last deploy</h3>
        {last ? (
          <div className="space-y-1 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <DeployState deploy={last} />
              <span className="text-foreground">
                <LocalTime iso={new Date(last.createdAt).toISOString()} />
              </span>
              {last.target !== "production" && <Badge>Test address</Badge>}
            </p>
            <p className="text-xs">
              <Who deploy={last} names={names} />
            </p>
            {last.errorMessage && <p className="text-xs text-danger">Vercel says: {last.errorMessage}</p>}
            {last.inspectorUrl && (
              <a href={last.inspectorUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                Build log on Vercel <ExternalLink aria-hidden="true" className="size-3" />
              </a>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted">No deploys yet.</p>
        )}
      </section>

      {canManage && (
        <section aria-label="Redeploy" className="flex flex-col gap-2 rounded-control border border-border bg-surface p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 text-xs">
            <p className="font-medium text-foreground">Redeploy: {plan.label}</p>
            <p className="text-muted">{plan.detail}</p>
          </div>
          <Button
            size="sm"
            className="shrink-0"
            disabled={plan.kind === "none" || busy !== null || ok.building}
            loading={busy === "redeploy"}
            onClick={() => {
              if (window.confirm(`Redeploy "${project}"?\n\n${plan.detail}\n\nVisitors keep seeing the current version until the new one is ready.`)) {
                void act("redeploy", { action: "redeploy" }, () => "Deploying. This usually takes a minute or two; this page updates by itself.");
              }
            }}
          >
            <Rocket aria-hidden="true" className="size-3.5" /> {ok.building ? "Deploying…" : "Redeploy"}
          </Button>
        </section>
      )}

      <details className="rounded-control border border-border" open={ok.deploys.length <= 3}>
        <summary className="cursor-pointer px-3 py-2 text-sm text-muted">Deploy history ({ok.deploys.length + ok.history.length})</summary>
        <ul className="divide-y divide-border">
          {ok.deploys.map((d) => (
            <li key={d.id} className="flex flex-col gap-2 px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-0.5">
                <p className="flex flex-wrap items-center gap-1.5">
                  <DeployState deploy={d} />
                  {d.current && <Badge tone="success">Live now</Badge>}
                  {d.target !== "production" && <Badge>Test address</Badge>}
                  <span className="text-foreground">
                    <LocalTime iso={new Date(d.createdAt).toISOString()} />
                  </span>
                </p>
                <p>
                  <Who deploy={d} names={names} />
                </p>
                {d.url && d.readyState === "READY" && (
                  <a href={d.url} target="_blank" rel="noopener noreferrer" className="break-all text-subtle hover:text-foreground hover:underline">
                    {host(d.url)}
                  </a>
                )}
              </div>
              {canManage && d.canMakeLive && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="shrink-0 self-start sm:self-auto"
                  disabled={busy !== null}
                  loading={busy === `live-${d.id}`}
                  onClick={() => {
                    const older = current ? d.createdAt < current.createdAt : true;
                    const when = new Date(d.createdAt).toLocaleString();
                    if (
                      window.confirm(
                        `${older ? "Roll back to" : "Make live"} the version deployed ${when}?\n\nVisitors see it within a minute, without a rebuild. You can switch back here any time.`,
                      )
                    ) {
                      void act(`live-${d.id}`, { action: "make_live", deploymentId: d.id }, (r) => (r.how === "rollback" ? "Rolled back. The earlier version is live." : "Done. That version is live."));
                    }
                  }}
                >
                  <RotateCcw aria-hidden="true" className="size-3.5" /> {current && d.createdAt < current.createdAt ? "Roll back to this" : "Make this live"}
                </Button>
              )}
            </li>
          ))}
          {ok.history.map((r) => (
            <li key={`${r.deploymentId}-${r.createdAt}`} className="px-3 py-2 text-xs text-muted">
              <LocalTime iso={r.createdAt} /> · {r.status} · {r.createdBy && names.people[r.createdBy] ? `by ${names.people[r.createdBy]} · ` : ""}
              {sourceText(r)} <span className="text-subtle">(no longer in Vercel&apos;s recent list)</span>
            </li>
          ))}
        </ul>
      </details>
      {!ok.historyAvailable && (
        <p className="flex items-start gap-1.5 text-[11px] text-subtle">
          <AlertTriangle aria-hidden="true" className="mt-px size-3 shrink-0" />
          Baba&apos;s own deploy history isn&apos;t set up on this server yet, so who deployed what from which chat isn&apos;t shown.
        </p>
      )}
    </Card>
  );
}

function DeployState({ deploy }: { deploy: Pick<WebsiteDeploy, "readyState"> }) {
  const s = stateOf(deploy.readyState);
  return (
    <Badge tone={s.tone}>
      <s.Icon aria-hidden="true" className={`mr-1 inline size-3 align-[-2px] ${deploy.readyState === "BUILDING" ? "animate-spin" : ""}`} />
      {s.text}
    </Badge>
  );
}
