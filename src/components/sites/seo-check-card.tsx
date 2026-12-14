"use client";

import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

type Issue = { key: string; page: string; message: string; severity: "fix" | "improve" };
type Check = { pages: number; issues: Issue[] };
type Watch = { enabled: boolean; lastSentOn: string | null; ready: boolean; canManage: boolean };

/**
 * The website page's "SEO check" card: problems on the website's pages that stop Google showing
 * it well (no AI, free), and the switch for the weekly SEO email (with "Send it now").
 */
export function SeoCheckCard({ siteId }: { siteId: string }) {
  const [check, setCheck] = useState<Check | null>(null);
  const [watch, setWatch] = useState<Watch | null>(null);
  const [busy, setBusy] = useState<"toggle" | "send" | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [all, setAll] = useState(false);

  useEffect(() => {
    let gone = false;
    const load = (url: string) => fetch(url).then(async (response) => ({ ok: response.ok, data: await response.json().catch(() => ({})) }));
    Promise.all([load(`/api/sites/${siteId}/seo`), load("/api/seo-watch")])
      .then(([c, w]) => {
        if (gone) return;
        if (c.ok) setCheck(c.data as Check);
        else setError(c.data.error ?? "Couldn't check the website.");
        if (w.ok) setWatch(w.data as Watch);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [siteId]);

  async function act(kind: "toggle" | "send") {
    setBusy(kind);
    setError("");
    setDone("");
    try {
      const response = await fetch("/api/seo-watch", kind === "toggle" ? { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: !watch?.enabled }) } : { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "That didn't work.");
      if (kind === "toggle") {
        setWatch(data as Watch);
        setDone((data as Watch).enabled ? "The weekly SEO email is on: it comes on Monday mornings." : "The weekly SEO email is off.");
      } else {
        setDone(data.notified ? `Sent to ${data.notified} owner${data.notified === 1 ? "" : "s"} and admin${data.notified === 1 ? "" : "s"} (bell${data.emailed ? " and email" : ""}).` : "Nobody to send it to yet.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  if (!check && !error) return null;
  const urgent = check?.issues.filter((i) => i.severity === "fix").length ?? 0;
  const shown = all ? (check?.issues ?? []) : (check?.issues ?? []).slice(0, 6);

  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Search aria-hidden="true" className="size-4 text-muted" /> SEO check
        </h2>
        <p className="mt-1 text-xs text-muted">Things on the current version that stop Google showing this website well. Free, no AI.</p>
      </div>
      {check &&
        (check.issues.length === 0 ? (
          <p className="text-sm text-success">
            No problems found on {check.pages} page{check.pages === 1 ? "" : "s"}.
          </p>
        ) : (
          <>
            <p className="text-sm">
              {check.issues.length} thing{check.issues.length === 1 ? "" : "s"} to improve on {check.pages} page{check.pages === 1 ? "" : "s"}
              {urgent ? `, ${urgent} to fix first` : ""}.
            </p>
            <ul className="divide-y divide-border rounded-control border border-border">
              {shown.map((issue) => (
                <li key={issue.key} className="px-3 py-2 text-sm">
                  {issue.severity === "fix" && <span className="mr-2 rounded bg-danger/10 px-1.5 py-0.5 text-xs font-medium text-danger">Fix</span>}
                  {issue.page !== "site" && <span className="mr-1 font-mono text-xs text-muted">{issue.page}</span>}
                  {issue.message}
                </li>
              ))}
            </ul>
            {check.issues.length > 6 && (
              <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
                {all ? "Show fewer" : `Show all ${check.issues.length}`}
              </Button>
            )}
            <p className="text-xs text-muted">Ask Baba to fix them: “Fix the SEO problems on this website”.</p>
          </>
        ))}
      {watch && (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm">
            Weekly SEO email: <strong>{watch.enabled ? "on" : "off"}</strong>
            <span className="text-xs text-muted">
              {" "}
              (Monday mornings to owners and admins: new and fixed problems on all your websites, and Google clicks when Search Console is connected
              {watch.lastSentOn ? `; last sent ${watch.lastSentOn}` : ""})
            </span>
          </p>
          {!watch.ready && <p className="text-xs text-warning">It starts once the database update 20270122090000_seo_watch.sql has been run.</p>}
          {watch.canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" loading={busy === "toggle"} disabled={busy !== null || !watch.ready} onClick={() => act("toggle")}>
                {watch.enabled ? "Turn off" : "Turn on"}
              </Button>
              <Button size="sm" variant="ghost" loading={busy === "send"} disabled={busy !== null} onClick={() => act("send")}>
                Send it now
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">Owners and admins can change this.</p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="text-sm text-success">
          {done}
        </p>
      )}
    </Card>
  );
}
