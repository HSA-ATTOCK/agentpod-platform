"use client";

import { CheckCircle2, ExternalLink, RefreshCw, Rocket, RotateCcw, XCircle } from "lucide-react";
import Link from "next/link";
import { useCallback, useState } from "react";
import { BrandLogo } from "@/components/integrations/brand-logo";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/config/routes";
import type { CloudflareWebsite } from "@/lib/integrations/cloudflare-website";
import type { CloudflareDeployEntry } from "@/lib/sites/website-model";

type Ok = Extract<CloudflareWebsite, { status: "ok" }>;
type Names = { people: Record<string, string>; chats: Record<string, string> };

const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

const HOW: Record<CloudflareDeployEntry["how"], string> = {
  chat: "from a chat",
  redeploy: "Redeploy on this page",
  rollback: "made live again",
};

function Who({ entry, names }: { entry: CloudflareDeployEntry; names: Names }) {
  const by = entry.by ? names.people[entry.by] : null;
  const chat = entry.conversationId ? names.chats[entry.conversationId] : null;
  return (
    <span className="text-muted">
      {by ? `by ${by} · ` : ""}
      {entry.siteVersion !== null ? `website version ${entry.siteVersion}` : "the website"}
      {chat && entry.conversationId ? (
        <>
          {" "}
          in{" "}
          <Link href={`${routes.ask}?c=${entry.conversationId}`} className="text-accent hover:underline">
            {chat}
          </Link>
        </>
      ) : (
        <> · {HOW[entry.how]}</>
      )}
    </span>
  );
}

function State({ entry }: { entry: CloudflareDeployEntry }) {
  return entry.status === "ready" ? (
    <Badge tone="success">
      <CheckCircle2 aria-hidden="true" className="mr-1 inline size-3 align-[-2px]" />
      Ready
    </Badge>
  ) : (
    <Badge tone="danger">
      <XCircle aria-hidden="true" className="mr-1 inline size-3 align-[-2px]" />
      Failed
    </Badge>
  );
}

/**
 * A website on the workspace's own Cloudflare account, like the Vercel panel: live addresses, its domains
 * and whether they answer, the last deploy, Redeploy, and the deploy history with Roll back.
 */
export function CloudflarePanel({ worker, initial, canManage, names, conversationId }: { worker: string; initial: CloudflareWebsite; canManage: boolean; names: Names; conversationId: string | null }) {
  const [data, setData] = useState<CloudflareWebsite>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const { toast, showToast } = useToast();

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const res = await fetch(`/api/websites/cloudflare?worker=${encodeURIComponent(worker)}`, { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as CloudflareWebsite | { error?: string } | null;
      if (!res.ok || !body || !("status" in body)) throw new Error((body as { error?: string } | null)?.error ?? "Couldn't reach Cloudflare.");
      setData(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reach Cloudflare.");
    } finally {
      setChecking(false);
    }
  }, [worker]);

  async function act(key: string, body: Record<string, unknown>, done: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch("/api/websites/cloudflare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ worker, ...body }) });
      const result = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(result.error ?? "That didn't work.");
      showToast(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  const ask = (prompt: string) => `${routes.ask}?${conversationId ? `c=${conversationId}&` : ""}prompt=${encodeURIComponent(prompt)}`;

  const heading = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <BrandLogo brand="cloudflare" name="Cloudflare" size="sm" />
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">On Cloudflare</h2>
          <p className="break-all text-xs text-subtle">
            Site {worker}
            {data.status === "ok" ? ` · account ${data.accountName}` : ""}
          </p>
        </div>
      </div>
      <Button size="sm" variant="ghost" onClick={() => void refresh()} loading={checking} aria-label="Check Cloudflare again">
        <RefreshCw aria-hidden="true" className="size-3.5" /> Check again
      </Button>
    </div>
  );

  if (data.status === "not_connected") {
    return (
      <Card className="space-y-3 p-4">
        {heading}
        <p className="text-sm text-muted">Cloudflare isn&apos;t connected to this workspace any more, so its live address and deploys can&apos;t be shown. The site itself stays online.</p>
        <ButtonLink href={routes.integrations} size="sm" variant="secondary">
          Connect Cloudflare
        </ButtonLink>
      </Card>
    );
  }
  if (data.status === "missing") {
    return (
      <Card className="space-y-3 p-4">
        {heading}
        <p className="text-sm text-muted">Baba has no record of this website on the connected Cloudflare account (the account may have been changed on the Integrations page).</p>
        {error && <Alert variant="error">{error}</Alert>}
      </Card>
    );
  }

  const ok: Ok = data;
  const last = ok.history[0];
  const plan = ok.plan;

  return (
    <Card className="space-y-4 p-4">
      {toast}
      {heading}
      {error && <Alert variant="error">{error}</Alert>}
      {ok.problem && <Alert variant="warning">Couldn&apos;t ask Cloudflare just now ({ok.problem}). These are the addresses Baba saved.</Alert>}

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
          <p className="text-sm text-muted">No address yet: connect a domain, or pick a workers.dev name in Cloudflare (Workers &amp; Pages).</p>
        )}
      </section>

      <section aria-label="Domains" className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-subtle">Domains and paths</h3>
        {ok.domains.length > 0 ? (
          <ul className="space-y-2">
            {ok.domains.map((d) => (
              <li key={d.name} className="rounded-control border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="break-all font-medium text-foreground">{d.name}</span>
                  <Badge tone={d.tone === "ok" ? "success" : d.tone === "waiting" ? "warning" : "neutral"}>{d.tone === "ok" ? "Working" : d.tone === "waiting" ? "Not answering yet" : "Unknown"}</Badge>
                </div>
                <p className="mt-1 text-xs text-muted">{d.text}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No domain of your own yet.</p>
        )}
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <ButtonLink size="sm" variant="secondary" href={ask(`Connect my domain to the Cloudflare site "${worker}". Ask me which domain first.`)}>
              {ok.domains.length ? "Ask Baba to connect another domain" : "Ask Baba to connect your domain"}
            </ButtonLink>
            <ButtonLink size="sm" variant="ghost" href={ask(`Show the Cloudflare site "${worker}" under a path of my domain, like example.com/shop. Ask me which domain and path first.`)}>
              Show it under a path (example.com/shop)
            </ButtonLink>
          </div>
        )}
      </section>

      <section aria-label="Last deploy" className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-subtle">Last deploy</h3>
        {last ? (
          <div className="space-y-1 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <State entry={last} />
              <span className="text-foreground">
                <LocalTime iso={last.at} />
              </span>
            </p>
            <p className="text-xs">
              <Who entry={last} names={names} />
            </p>
            {last.error && <p className="text-xs text-danger">Cloudflare says: {last.error}</p>}
            {last.status === "ready" && last.files !== undefined && (
              <p className="text-xs text-subtle">
                {last.files} files, {last.uploaded ?? 0} of them new or changed
              </p>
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
            disabled={plan.kind === "none" || busy !== null}
            loading={busy === "redeploy"}
            loadingText="Deploying…"
            onClick={() => {
              if (window.confirm(`Redeploy "${worker}" on Cloudflare?\n\n${plan.detail}\n\nIt usually takes a few seconds; visitors see the new version straight after.`)) {
                void act("redeploy", { action: "redeploy" }, `Done. Version ${plan.version} is live on Cloudflare.`);
              }
            }}
          >
            <Rocket aria-hidden="true" className="size-3.5" /> Redeploy
          </Button>
        </section>
      )}

      <details className="rounded-control border border-border" open={ok.history.length <= 3}>
        <summary className="cursor-pointer px-3 py-2 text-sm text-muted">Deploy history ({ok.history.length})</summary>
        {ok.history.length ? (
          <ul className="divide-y divide-border">
            {ok.history.map((h) => (
              <li key={`${h.at}-${h.status}`} className="flex flex-col gap-2 px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-0.5">
                  <p className="flex flex-wrap items-center gap-1.5">
                    <State entry={h} />
                    {h.liveNow && <Badge tone="success">Live now</Badge>}
                    <span className="text-foreground">
                      <LocalTime iso={h.at} />
                    </span>
                  </p>
                  <p>
                    <Who entry={h} names={names} />
                  </p>
                  {h.error && <p className="text-danger">{h.error}</p>}
                </div>
                {canManage && h.canMakeLive && h.siteVersion !== null && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="shrink-0 self-start sm:self-auto"
                    disabled={busy !== null}
                    loading={busy === `live-${h.siteVersion}`}
                    onClick={() => {
                      const verb = h.older ? "Roll back to" : "Make live";
                      if (window.confirm(`${verb} website version ${h.siteVersion} on Cloudflare?\n\nVisitors see it within seconds. You can switch back here any time.`)) {
                        void act(`live-${h.siteVersion}`, { action: "make_live", version: h.siteVersion }, `Done. Version ${h.siteVersion} is live on Cloudflare.`);
                      }
                    }}
                  >
                    <RotateCcw aria-hidden="true" className="size-3.5" /> {h.older ? "Roll back to this" : "Make this live"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 pb-3 text-xs text-muted">No deploys recorded yet.</p>
        )}
      </details>
    </Card>
  );
}
