import "server-only";
import { Workflow } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

/**
 * Where this website's form messages go besides Baba: the n8n workflow it's linked to, and how the last
 * send went. Nothing when n8n isn't connected. Server component: the caller has already checked the site
 * belongs to this workspace.
 */
export async function N8nFormCard({ siteId, workspaceId, siteName }: { siteId: string; workspaceId: string; siteName: string }) {
  const db = getSupabaseAdmin();
  const [{ data: link, error }, { count: connected }] = await Promise.all([
    db.from("site_n8n_forms").select("workflow_name, webhook_path, last_sent_at, last_error").eq("site_id", siteId).eq("workspace_id", workspaceId).maybeSingle(),
    db.from("integrations").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("provider", "n8n"),
  ]);
  if (error || !connected) return null;
  const ask = (prompt: string) => `${routes.ask}?prompt=${encodeURIComponent(prompt)}`;
  return (
    <Card className="space-y-2 p-4 text-sm">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Workflow aria-hidden="true" className="size-4 text-accent" /> Form messages to n8n
      </h2>
      {link ? (
        <>
          <p className="text-muted">
            Each form message is also sent to the n8n workflow <span className="font-medium text-foreground">&ldquo;{link.workflow_name}&rdquo;</span>. It&apos;s still saved here and emailed as before.
          </p>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {link.last_sent_at ? (
              <>
                <Badge tone={link.last_error ? "danger" : "success"}>{link.last_error ? "Last one didn't arrive" : "Arriving"}</Badge>
                <span className="text-muted">
                  last sent <LocalTime iso={link.last_sent_at} format="relative" />
                </span>
              </>
            ) : (
              <Badge>Nothing sent yet</Badge>
            )}
          </div>
          {link.last_error && <p className="text-xs text-danger">{link.last_error}</p>}
          <Link href={ask(link.last_error ? `Form messages from my website "${siteName}" aren't reaching my n8n workflow "${link.workflow_name}". Find out why and fix it.` : `Change where the form messages from my website "${siteName}" go in n8n.`)} className="inline-block text-xs text-accent hover:underline">
            {link.last_error ? "Ask Baba to fix it" : "Ask Baba to change it"}
          </Link>
        </>
      ) : (
        <p className="text-muted">
          Form messages stay in Baba.{" "}
          <Link href={ask(`When someone fills in a form on my website "${siteName}", also send it to n8n and `)} className="text-accent hover:underline">
            Send them to an n8n workflow too
          </Link>{" "}
          (for example to add each one to your CRM or post it in Slack).
        </p>
      )}
    </Card>
  );
}
