import { ArrowRight, Globe, Rocket } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import type { WebsiteListItem } from "@/lib/sites/website-model";

const DEPLOY_TEXT: Record<string, { text: string; tone: "success" | "warning" | "danger" | "info" | "neutral" }> = {
  ready: { text: "Deployed", tone: "success" },
  building: { text: "Deploying", tone: "info" },
  failed: { text: "Last deploy failed", tone: "danger" },
  canceled: { text: "Last deploy cancelled", tone: "neutral" },
  timeout: { text: "Deploying", tone: "info" },
  unknown: { text: "Deployed", tone: "neutral" },
};

const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * Every website in the workspace, one card each, linking to its page (preview, live address,
 * domain, deploys, files, Redeploy and Roll back).
 */
export function WebsitesList({ items, newMessages, vercelProblem }: { items: WebsiteListItem[]; newMessages: Record<string, number>; vercelProblem: string | null }) {
  if (items.length === 0) {
    return (
      <EmptyState
        icon={Globe}
        title="No websites yet"
        description="Ask Baba to build one, e.g. “Build a website for my dental clinic with services, team and contact pages.” You'll get a preview link, and Baba can put it live on your Vercel or Cloudflare account."
        action={<ButtonLink href={routes.ask}>Ask Baba</ButtonLink>}
      />
    );
  }
  return (
    <div className="space-y-3">
      {vercelProblem && (
        <p role="status" className="rounded-control border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-muted">
          Couldn&apos;t ask Vercel for the live addresses just now ({vercelProblem}). Each website&apos;s page tries again.
        </p>
      )}
      <ul className="grid gap-3 lg:grid-cols-2">
        {items.map((w) => {
          const deploy = w.lastDeploy ? DEPLOY_TEXT[w.lastDeploy.status] : null;
          const live = w.liveUrls[0] ?? w.cloudflare?.urls[0] ?? w.babaLiveUrl;
          const hosts = [w.vercelProjects.length ? `on Vercel as ${w.vercelProjects.join(", ")}` : "", w.cloudflare ? `on Cloudflare as ${w.cloudflare.worker}` : ""].filter(Boolean);
          const messages = newMessages[w.id] ?? 0;
          return (
            <li key={`${w.kind}-${w.id}`}>
              <Card className="relative flex h-full flex-col gap-3 p-4 transition-colors hover:border-border-strong has-[h2_a:focus-visible]:outline-2 has-[h2_a:focus-visible]:outline-offset-2 has-[h2_a:focus-visible]:outline-ring">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="break-words text-base font-semibold text-foreground">
                      <Link href={w.href} className="after:absolute after:inset-0 after:content-[''] focus-visible:outline-none">
                        {w.name}
                      </Link>
                    </h2>
                    <p className="text-xs text-subtle">{w.kind === "app" ? `App on Vercel · ${w.id}` : hosts.length ? `Website · ${hosts.join(" · ")}` : "Website"}</p>
                  </div>
                  <ArrowRight aria-hidden="true" className="mt-1 size-4 shrink-0 text-subtle" />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {w.previewState === "live" && <Badge tone="success">Preview live</Badge>}
                  {w.previewState === "expired" && <Badge tone="warning">Preview expired</Badge>}
                  {w.previewState === "off" && <Badge tone="neutral">Preview switched off</Badge>}
                  {live ? <Badge tone="success">Live</Badge> : <Badge tone="neutral">Not live yet</Badge>}
                  {deploy && w.lastDeploy && w.lastDeploy.status !== "ready" && <Badge tone={deploy.tone}>{deploy.text}</Badge>}
                  {w.cloudflare?.history[0]?.status === "failed" && <Badge tone="danger">Last Cloudflare deploy failed</Badge>}
                  {messages > 0 && <Badge tone="accent">{messages} new message{messages === 1 ? "" : "s"}</Badge>}
                </div>
                <dl className="grid gap-1 text-xs">
                  {live && (
                    <div className="flex min-w-0 gap-2">
                      <dt className="w-16 shrink-0 text-subtle">Live</dt>
                      {/* Above the card's link so it opens the site itself */}
                      <dd className="relative z-10 min-w-0 truncate">
                        <a href={live} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                          {host(live)}
                        </a>
                      </dd>
                    </div>
                  )}
                  {w.previewUrl && w.previewState === "live" && (
                    <div className="flex min-w-0 gap-2">
                      <dt className="w-16 shrink-0 text-subtle">Preview</dt>
                      <dd className="relative z-10 min-w-0 truncate">
                        <a href={w.previewUrl} target="_blank" rel="noopener noreferrer" className="text-muted hover:text-foreground hover:underline">
                          {host(w.previewUrl)}
                        </a>
                      </dd>
                    </div>
                  )}
                  {(w.lastDeploy || w.cloudflare) && (
                    <div className="flex gap-2">
                      <dt className="w-16 shrink-0 text-subtle">
                        <Rocket aria-hidden="true" className="mr-1 inline size-3 align-[-1px]" />
                        Deploy
                      </dt>
                      <dd className="text-muted">
                        <LocalTime iso={[w.lastDeploy?.at, w.cloudflare?.at].filter((a): a is string => Boolean(a)).sort().at(-1) ?? ""} format="relative" />
                      </dd>
                    </div>
                  )}
                </dl>
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
