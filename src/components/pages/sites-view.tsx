"use client";

import { downloadCsvFile, toCsv } from "@/lib/csv";
import { Check, ExternalLink, RotateCcw, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ReplyDraft } from "@/components/sites/reply-draft";
import { LocalTime } from "@/components/ui/local-time";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/config/routes";
import { formatSubmission, submissionKind, submissionMeta, visitorFields } from "@/lib/sites/submission-format";

export type SiteRow = {
  id: string;
  name: string;
  url: string;
  status: string;
  currentVersion: number | null;
  expiresAt: string;
  expired: boolean;
  conversationId: string | null;
  productionUrl: string | null;
  productionVersion: number | null;
  customDomain: string | null;
  domainStatus: string | null;
  domainRecords: { type: string; name: string; value: string; purpose: string }[];
  submissions: { id: string; form: string; data: Record<string, string>; createdAt: string }[];
  versions: { version: number; note: string | null; createdAt: string; fileCount: number }[];
};

/** Saves a site's form messages as a CSV file (opens in Excel or Google Sheets). */
function downloadCsv(site: SiteRow) {
  const keys = [...new Set(site.submissions.flatMap((f) => Object.keys(visitorFields(f.data))))];
  const csv = toCsv([
    ["date", "form", "reference", "handled", ...keys],
    ...site.submissions.map((f) => {
      const meta = submissionMeta(f.data);
      return [f.createdAt, f.form, meta.reference ?? "", meta.doneAt ?? "", ...keys.map((k) => f.data[k] ?? "")];
    }),
  ]);
  downloadCsvFile(csv, `${site.name.replace(/[^\w-]+/g, "-")}-messages.csv`);
}

/** Orders, bookings and messages sent on the site: newest first, handled ones tucked away. */
function SiteMessages({
  site,
  canManage,
  busy,
  act,
}: {
  site: SiteRow;
  canManage: boolean;
  busy: string | null;
  act: (key: string, body: Record<string, unknown>, done: string) => Promise<void>;
}) {
  const [showHandled, setShowHandled] = useState(false);
  // Opened from "Baba noticed" (…#messages): open the list and bring it into view
  const opened = useCallback((element: HTMLDetailsElement | null) => {
    if (element && window.location.hash === "#messages") {
      element.open = true;
      element.scrollIntoView({ block: "start" });
    }
  }, []);
  const open = site.submissions.filter((f) => !submissionMeta(f.data).doneAt);
  const handled = site.submissions.length - open.length;
  const list = (showHandled ? site.submissions : open).slice(0, 50);
  return (
    <details ref={opened} id="messages" className="scroll-mt-20 rounded-control border border-border">
      <summary className="cursor-pointer px-3 py-2 text-sm text-muted">
        Form messages ({open.length} new{handled ? `, ${handled} handled` : ""})
      </summary>
      <div className="space-y-2 p-3">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <button type="button" onClick={() => downloadCsv(site)} className="text-xs font-medium text-accent hover:underline">
            Download as CSV
          </button>
          {handled > 0 && (
            <button type="button" onClick={() => setShowHandled((v) => !v)} className="text-xs font-medium text-accent hover:underline">
              {showHandled ? "Hide handled" : `Show handled (${handled})`}
            </button>
          )}
        </div>
        {list.length === 0 && <p className="text-sm text-muted">Nothing new. Everything has been handled.</p>}
        <ul className="divide-y divide-border">
          {list.map((f) => {
            const meta = submissionMeta(f.data);
            const key = `m-${f.id}`;
            return (
              <li key={f.id} className={`py-2 text-sm ${meta.doneAt ? "opacity-60" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted">
                    {submissionKind(f.form)}
                    {meta.reference && <span className="font-mono text-foreground"> #{meta.reference}</span>} · <LocalTime iso={f.createdAt} />
                    {meta.doneAt && <> · handled <LocalTime iso={meta.doneAt} /></>}
                  </p>
                  {canManage &&
                    (meta.doneAt ? (
                      <Button size="sm" variant="ghost" loading={busy === key} onClick={() => act(key, { action: "message_done", submissionId: f.id, done: false }, "Moved back to new.")}>
                        <Undo2 aria-hidden="true" className="size-3.5" /> Not handled
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" loading={busy === key} onClick={() => act(key, { action: "message_done", submissionId: f.id, done: true }, "Marked as handled.")}>
                        <Check aria-hidden="true" className="size-3.5" /> Mark handled
                      </Button>
                    ))}
                </div>
                <dl className="mt-1 grid gap-x-3 gap-y-0.5 sm:grid-cols-[8rem_1fr]">
                  {formatSubmission(f.data).map((r, i) => (
                    <div key={`${r.label}-${i}`} className="contents">
                      <dt className="text-xs text-subtle sm:pt-0.5">{r.label}</dt>
                      <dd className={`whitespace-pre-wrap break-words ${r.emphasis ? "font-semibold text-foreground" : "text-foreground"}`}>
                        {r.lines ? (
                          <ul className="list-disc space-y-0.5 pl-4">
                            {r.lines.map((l, j) => (
                              <li key={j}>{l}</li>
                            ))}
                          </ul>
                        ) : r.link ? (
                          <a href={r.link.href} className="text-accent hover:underline">
                            {r.value}
                          </a>
                        ) : (
                          r.value
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
                {canManage && !meta.doneAt && <ReplyDraft siteId={site.id} submissionId={f.id} />}
              </li>
            );
          })}
        </ul>
      </div>
    </details>
  );
}

/**
 * One Baba website on its page: the preview link, publishing on Baba's own hosting, its domain there,
 * its form messages and every version (restore any of them). Vercel is shown separately (VercelPanel).
 */
export function SiteManager({ site: s, canManage, productionAvailable }: { site: SiteRow; canManage: boolean; productionAvailable: boolean }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(key: string, body: Record<string, unknown>, done: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch("/api/sites", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) throw new Error(data.error ?? "That didn't work.");
      if (data.message) window.alert(data.message);
      showToast(done);
      if (body.action === "delete") router.push(routes.sites);
      else router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  const expired = s.expired;
  return (
    <div className="space-y-4">
      {toast}
      {error && <Alert variant="error">{error}</Alert>}
          <Card className="space-y-4 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-foreground">Preview on Baba</h2>
                  {s.status === "disabled" ? <Badge tone="neutral">Switched off</Badge> : expired ? <Badge tone="warning">Expired</Badge> : <Badge tone="success">Preview live</Badge>}
                  <Badge>Version {s.currentVersion ?? "—"}</Badge>
                </div>
                <p className="mt-1 break-all text-xs text-muted">{s.url}</p>
                <p className="text-[11px] text-subtle">
                  Preview link works until <LocalTime iso={s.expiresAt} format="date" /> (publishing again extends it).
                </p>
                {s.productionUrl && (
                  <p className="mt-1 text-xs text-success">
                    Live (version {s.productionVersion}):{" "}
                    <a href={s.productionUrl} target="_blank" rel="noopener noreferrer" className="underline">
                      {s.productionUrl}
                    </a>
                  </p>
                )}
                {s.customDomain && (
                  <div className="mt-2 space-y-1 rounded-control border border-border p-2 text-xs">
                    <p className="text-foreground">
                      Your domain: <span className="font-medium">{s.customDomain}</span> —{" "}
                      {s.domainStatus === "live" ? (
                        <a href={`https://${s.customDomain}`} target="_blank" rel="noopener noreferrer" className="text-success underline">
                          live
                        </a>
                      ) : s.domainStatus === "deploying" ? (
                        <span className="text-info">setting up (add the record below)</span>
                      ) : s.domainStatus === "failed" ? (
                        <span className="text-danger">failed — add it again</span>
                      ) : (
                        <span className="text-warning">waiting for the DNS record below</span>
                      )}
                    </p>
                    {s.domainStatus !== "live" &&
                      s.domainRecords.map((r) => (
                        <p key={r.name} className="break-all font-mono text-[11px] text-muted">
                          {r.type} {r.name} → {r.value} <span className="font-sans text-subtle">({r.purpose})</span>
                        </p>
                      ))}
                    {canManage && s.domainStatus !== "live" && (
                      <Button size="sm" variant="secondary" loading={busy === `chk-${s.id}`} onClick={() => act(`chk-${s.id}`, { action: "domain_check", siteId: s.id }, "Checked.")}>
                        Check domain
                      </Button>
                    )}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {s.status !== "disabled" && !expired && (
                  // A plain link: the preview is a website, not a page of the app (so nothing to prefetch)
                  <a href={s.url} target="_blank" rel="noopener noreferrer" className={buttonClasses({ size: "sm" })}>
                    <ExternalLink aria-hidden="true" className="size-3.5" /> Open preview
                  </a>
                )}
                {s.conversationId && (
                  <ButtonLink href={`${routes.ask}?c=${s.conversationId}`} size="sm" variant="secondary">
                    Request changes
                  </ButtonLink>
                )}
                {canManage && productionAvailable && s.currentVersion !== null && (
                  <Button
                    size="sm"
                    loading={busy === `pub-${s.id}`}
                    onClick={() => {
                      if (window.confirm(`Publish version ${s.currentVersion} of "${s.name}" to its live address? Anyone on the internet will be able to see it.`)) {
                        void act(`pub-${s.id}`, { action: "publish", siteId: s.id }, "Published live.");
                      }
                    }}
                  >
                    {s.productionUrl ? "Update live site" : "Publish live"}
                  </Button>
                )}
                {canManage && productionAvailable && s.productionUrl && (
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busy === `dom-${s.id}`}
                    onClick={() => {
                      const domain = window.prompt("Your domain for this site (e.g. www.example.com):", s.customDomain ?? "");
                      if (domain) void act(`dom-${s.id}`, { action: "domain", siteId: s.id, domain }, "Domain saved.");
                    }}
                  >
                    Use my domain
                  </Button>
                )}
                {canManage && (
                  <>
                    <Button size="sm" variant="ghost" loading={busy === `st-${s.id}`} onClick={() => act(`st-${s.id}`, { action: s.status === "disabled" ? "enable" : "disable", siteId: s.id }, "Updated.")}>
                      {s.status === "disabled" ? "Switch on" : "Switch off"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-danger"
                      loading={busy === `del-${s.id}`}
                      onClick={() => {
                        if (window.confirm(`Delete "${s.name}" and all its versions? The preview link stops working.`)) void act(`del-${s.id}`, { action: "delete", siteId: s.id }, "Website deleted.");
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </div>
            </div>
            {s.submissions.length > 0 && <SiteMessages site={s} canManage={canManage} busy={busy} act={act} />}
            <details className="rounded-control border border-border">
              <summary className="cursor-pointer px-3 py-2 text-sm text-muted">Version history ({s.versions.length})</summary>
              <ul className="divide-y divide-border">
                {s.versions.map((v) => (
                  <li key={v.version} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="text-foreground">
                      Version {v.version} <span className="text-xs text-muted">· {v.fileCount} files · <LocalTime iso={v.createdAt} /></span>
                      {v.note && <span className="block text-xs text-muted">{v.note}</span>}
                    </span>
                    {v.version === s.currentVersion ? (
                      <Badge tone="success">Live</Badge>
                    ) : (
                      canManage && (
                        <Button size="sm" variant="secondary" loading={busy === `v-${s.id}-${v.version}`} onClick={() => act(`v-${s.id}-${v.version}`, { action: "restore", siteId: s.id, version: v.version }, `Version ${v.version} is live again.`)}>
                          <RotateCcw aria-hidden="true" className="size-3.5" /> Restore
                        </Button>
                      )
                    )}
                  </li>
                ))}
              </ul>
            </details>
          </Card>
    </div>
  );
}
