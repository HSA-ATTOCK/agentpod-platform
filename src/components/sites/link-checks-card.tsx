import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { linkChecksFor } from "@/lib/sites/link-watch";

const KIND_LABEL: Record<string, string> = {
  preview: "Preview link",
  live: "Live link",
  domain: "Own domain",
  vercel: "Vercel",
  cloudflare: "Cloudflare",
};

/**
 * The last daily check of each address this website is reachable at (Baba opens each one in a real browser
 * about once a day, and right after every publish). Server component: the caller has already checked the site
 * belongs to this workspace.
 */
export async function LinkChecksCard({ siteId, workspaceId }: { siteId: string; workspaceId: string }) {
  const checks = await linkChecksFor(siteId, workspaceId).catch(() => []);
  if (!checks.length) return null;
  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="text-sm font-semibold">Daily link checks</h2>
        <p className="text-xs text-muted">Baba opens each link like a visitor about once a day. You get a notification if one stops working.</p>
      </div>
      <ul className="space-y-3">
        {checks.map((c) => {
          const lines = (c.summary ?? "").split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2)).slice(0, 4);
          return (
            <li key={c.url} className="space-y-1 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={c.broken ? "danger" : c.ok ? "success" : "warning"}>{c.broken ? "Not working" : c.ok ? "Working" : "Small problems"}</Badge>
                <span className="text-muted">{KIND_LABEL[c.kind] ?? c.kind}</span>
                {c.checked_at && (
                  <span className="text-xs text-muted">
                    · checked <LocalTime iso={c.checked_at} format="relative" />
                  </span>
                )}
              </div>
              <a href={c.url} target="_blank" rel="noopener noreferrer" className="block break-all text-xs text-accent hover:underline">
                {c.url}
              </a>
              {!c.ok && lines.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
                  {lines.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
