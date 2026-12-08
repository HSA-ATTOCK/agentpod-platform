"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { LocalTime } from "@/components/ui/local-time";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { MemberRecord } from "@/types/app-data";

type Entry = {
  id: number;
  created_at: string;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details: { label?: string; changes?: Record<string, unknown>; [key: string]: unknown } | null;
};

const PAGE = 50;

const THING: Record<string, string> = {
  workspaces: "workspace settings",
  workspace_members: "team member",
  workspace_invites: "invite",
  workflows: "workflow",
  memory_entries: "memory",
  knowledge_documents: "document",
};

const FIELD: Record<string, string> = {
  name: "name",
  title: "title",
  role: "role",
  email: "email",
  status: "status",
  category: "category",
  content: "text",
  enabled: "schedule on",
  frequency: "how often",
  time_of_day: "time",
  day_of_week: "day",
  cap_usd: "spending cap",
  instruction: "instructions",
  steps: "steps",
  business_context: "business instructions",
  task_cap_usd: "spending cap per task",
  monthly_limit_usd: "monthly limit",
  timezone: "time zone",
  industry: "industry",
  company_size: "company size",
  logo_url: "logo",
  quality: "AI quality",
  webhook_token_hash: "webhook link",
};

/** Things the app logs itself (not database changes), in words. */
const APP_ACTIONS: Record<string, string> = {
  "account.data_exported": "downloaded the workspace's data",
  "integration.connected": "connected an app",
  "integration.disconnected": "disconnected an app",
  "integration.app_saved": "saved an app setup",
  "integration.app_removed": "removed an app setup",
  "custom_agent.created": "created a custom agent",
  "custom_agent.updated": "changed a custom agent",
  "custom_agent.deleted": "deleted a custom agent",
  "custom_agent.run": "ran a custom agent",
  "site.deleted": "deleted a website",
  "site.preview_published": "published a website preview",
  "site.published_production": "published a website live",
  "site.version_restored": "restored an earlier website version",
  "site.custom_domain_requested": "asked for a custom domain",
  "site.custom_domain_deploying": "set up a custom domain",
  "site.custom_domain_live": "custom domain went live",
  "workspace.limits_updated": "changed the plan or limits (Baba administrator)",
};

/** Trusted actions (steps Baba may do without asking), in words. */
function describeTrust(entry: Entry) {
  const [, verb] = entry.action.split(".");
  const what =
    entry.target_type === "vercel_deploy"
      ? `deploys of the Vercel project ${show(entry.target_id)}`
      : entry.target_type === "cloudflare_deploy"
        ? `deploys of the Cloudflare site ${show(entry.target_id)}`
        : `DNS changes for ${show(entry.target_id)}`;
  const until = typeof entry.details?.expiresAt === "string" ? `until ${new Date(entry.details.expiresAt).toLocaleString()}` : "until removed";
  if (verb === "created") return `let Baba do ${what} without asking (${until})`;
  if (verb === "removed") return `stopped Baba doing ${what} without asking`;
  return `Baba did one of the ${what} without asking (trusted action)`;
}

function show(value: unknown) {
  if (value === null || value === undefined || value === "") return "empty";
  const text = String(value);
  if (text === "true") return "on";
  if (text === "false") return "off";
  return text.length > 80 ? `“${text.slice(0, 80)}…”` : `“${text}”`;
}

/** One line in words: what was done, to what, and what changed. */
function describe(entry: Entry, memberName: (id: string) => string | undefined) {
  const [table, verb] = entry.action.split(".");
  if (table === "trust") return { summary: describeTrust(entry), changes: [] as string[] };
  const thing = THING[table];
  if (!thing) return { summary: APP_ACTIONS[entry.action] ?? entry.action.replace(/[._]/g, " "), changes: [] as string[] };
  const raw = entry.details?.label;
  const label = table === "workspace_members" && raw ? (memberName(raw) ?? "a person") : raw;
  const named = label ? ` ${show(label)}` : "";
  const changes = Object.entries(entry.details?.changes ?? {}).map(([field, change]) => {
    const name = FIELD[field] ?? field.replace(/_/g, " ");
    if (change && typeof change === "object" && "to" in change) {
      const { from, to } = change as { from: unknown; to: unknown };
      if (to === "[hidden]") return `${name} changed`;
      if (to === "[changed]") return `${name} changed`;
      return `${name}: ${show(from)} → ${show(to)}`;
    }
    return `${name}: ${show(change)}`;
  });
  const summary =
    table === "workspace_members"
      ? verb === "created"
        ? `added${named} to the team`
        : verb === "deleted"
          ? `removed${named} from the team`
          : `changed the role of${named}`
      : table === "workspaces"
        ? verb === "created"
          ? "created this workspace"
          : "changed the workspace settings"
        : `${verb === "created" ? "added" : verb === "deleted" ? "deleted" : "changed"} the ${thing}${named}`;
  // For added/removed things, the name is already in the sentence
  return { summary, changes: verb === "updated" ? changes : changes.filter((c) => !/^(name|title|text|email):/.test(c)) };
}

/** Settings → Change log: who changed what in this workspace, newest first (owners and admins). */
export function ChangeLog({ workspaceId, members }: { workspaceId: string; members: MemberRecord[] }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(before?: number) {
    let query = getSupabaseBrowser()
      .from("audit_logs")
      .select("id, created_at, actor_id, actor_email, action, target_type, target_id, details")
      .eq("workspace_id", workspaceId)
      .order("id", { ascending: false })
      .limit(PAGE + 1);
    if (before !== undefined) query = query.lt("id", before);
    const { data, error: loadError } = await query;
    if (loadError) return null;
    const rows = (data ?? []) as unknown as Entry[];
    return { rows: rows.slice(0, PAGE), more: rows.length > PAGE };
  }

  useEffect(() => {
    let cancelled = false;
    void load().then((page) => {
      if (cancelled) return;
      if (!page) return setError("Couldn't load the change log. Please try again.");
      setEntries(page.rows);
      setMore(page.more);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per workspace
  }, [workspaceId]);

  async function loadMore() {
    if (!entries?.length) return;
    setLoading(true);
    const page = await load(entries[entries.length - 1].id);
    setLoading(false);
    if (!page) return setError("Couldn't load older changes. Please try again.");
    setEntries([...entries, ...page.rows]);
    setMore(page.more);
  }

  const byId = new Map(members.map((m) => [m.userId, m.name || m.email]));
  const memberName = (id: string) => byId.get(id);
  const who = (e: Entry) => (e.actor_id ? (byId.get(e.actor_id) ?? e.actor_email ?? "Someone who has left") : "Baba");

  if (error) return <p role="alert" className="text-sm text-danger">{error}</p>;
  if (!entries) return <p className="text-sm text-muted">Loading…</p>;
  if (!entries.length) return <p className="text-sm text-muted">No changes yet. Changes to settings, the team, invites, workflows, memory and documents show here.</p>;

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-border rounded-card border border-border">
        {entries.map((entry) => {
          const { summary, changes } = describe(entry, memberName);
          return (
            <li key={entry.id} className="space-y-1 p-3">
              <p className="text-sm text-foreground">
                <span className="font-medium">{who(entry)}</span> {summary}
              </p>
              {changes.length > 0 && (
                <ul className="space-y-0.5">
                  {changes.map((c, i) => (
                    <li key={i} className="break-words text-xs text-muted">
                      {c}
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-[11px] text-subtle">
                <LocalTime iso={entry.created_at} />
              </p>
            </li>
          );
        })}
      </ul>
      {more && (
        <Button variant="secondary" size="sm" loading={loading} onClick={() => void loadMore()}>
          Show older changes
        </Button>
      )}
    </div>
  );
}
