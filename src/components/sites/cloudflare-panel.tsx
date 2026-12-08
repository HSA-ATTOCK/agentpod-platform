import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { BrandLogo } from "@/components/integrations/brand-logo";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import type { CloudflareHosting } from "@/lib/sites/website-model";

const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** A website's home on the workspace's own Cloudflare account: its addresses, and whether it has the newest version. */
export function CloudflarePanel({ hosting, currentVersion, conversationId }: { hosting: CloudflareHosting; currentVersion: number | null; conversationId: string | null }) {
  const behind = hosting.version !== null && currentVersion !== null && currentVersion > hosting.version;
  const ownDomain = hosting.urls.some((u) => !u.endsWith(".workers.dev"));
  const chat = conversationId ? (
    <Link href={`${routes.ask}?c=${conversationId}`} className="text-accent hover:underline">
      the chat
    </Link>
  ) : (
    "a chat"
  );
  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <BrandLogo brand="cloudflare" name="Cloudflare" size="sm" />
          <div>
            <h2 className="font-semibold text-foreground">Live on Cloudflare</h2>
            <p className="text-xs text-muted">
              On your Cloudflare account as &ldquo;{hosting.worker}&rdquo;{hosting.version !== null ? ` · version ${hosting.version}` : ""} · put there <LocalTime iso={hosting.at} format="relative" />
            </p>
          </div>
        </div>
        <Badge tone="success">Live</Badge>
      </div>
      {hosting.urls.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {hosting.urls.map((url) => (
            <li key={url} className="min-w-0 truncate">
              <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                {host(url)} <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No address yet: connect a domain, or pick a workers.dev name in Cloudflare (Workers &amp; Pages).</p>
      )}
      {behind && (
        <p role="status" className="rounded-control border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-muted">
          Version {currentVersion} is newer and isn&rsquo;t on Cloudflare yet. To update it, ask Baba in {chat}: &ldquo;Put the newest version on Cloudflare&rdquo;.
        </p>
      )}
      {!ownDomain && (
        <p className="text-xs text-muted">
          Want your own domain? Ask Baba in {chat}: &ldquo;Connect example.com to this website on Cloudflare&rdquo;.
        </p>
      )}
    </Card>
  );
}
