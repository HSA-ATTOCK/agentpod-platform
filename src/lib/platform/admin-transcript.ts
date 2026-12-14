import { answerToMarkdown, formatDuration } from "@/lib/replay";
import type { ChatItem } from "@/types/chat";

/**
 * Admin → Workspaces → a chat: the whole chat as the platform admin reads it. Unlike a public
 * replay it keeps everything (approval details, errors, steps, connection cards, file names), but
 * never a secret value: a setting's value typed into a Vercel card, or a signed upload token.
 * Kept free of server and icon imports so the page and the tests can both use it.
 */

export type TranscriptEntry = {
  id: string;
  /** Who it came from: the person in the chat, Baba (and its specialists), or the app itself. */
  who: "person" | "baba" | "app";
  label: string;
  /** Markdown text (messages and replies). */
  text?: string;
  /** Plain lines of detail. */
  lines?: string[];
  tone?: "danger" | "warning";
  /** A file Baba made: the admin can download it. */
  file?: { id: string; name: string };
  /** When it was sent (ms since 1970), for a person's message. */
  at?: number;
};

const STEP_MARK = { done: "✓", running: "…", pending: "○", failed: "✗" } as const;

export function adminTranscript(items: ChatItem[]): TranscriptEntry[] {
  return items.map((item): TranscriptEntry => {
    const base = { id: item.id };
    switch (item.type) {
      case "user":
        return {
          ...base,
          who: "person",
          label: item.model ? `Message (model: ${item.model.model}${item.model.effort ? `, ${item.model.effort}` : ""})` : "Message",
          text: item.text,
          lines: item.attachments.map((a) => `Attached: ${a.name}${a.sizeLabel ? ` (${a.sizeLabel})` : ""}`),
          at: item.sentAt,
        };
      case "progress":
        return {
          ...base,
          who: "baba",
          label: item.title || "Steps",
          lines: item.steps.map((s) => `${STEP_MARK[s.status]} ${s.label}${s.agent ? ` · ${s.agent}` : ""} (${s.status})${s.detail ? ` — ${s.detail}` : ""}`),
          tone: item.steps.some((s) => s.status === "failed") ? "warning" : undefined,
        };
      case "sources":
        return { ...base, who: "baba", label: `Sources (${item.sources.length} of ${item.totalCount})`, lines: item.sources.map((s) => `${s.title} — ${s.url}`) };
      case "answer":
        return { ...base, who: "baba", label: "Reply", text: answerToMarkdown(item.blocks) };
      case "markdown":
      case "text":
        return { ...base, who: "baba", label: "Reply", text: item.text };
      case "file":
        return {
          ...base,
          who: "baba",
          label: "File",
          lines: [`${item.file.name} (${item.file.kind}, ${item.file.sizeLabel})`],
          file: item.file.downloadUrl ? { id: item.file.id, name: item.file.name } : undefined,
        };
      case "approval":
        return {
          ...base,
          who: "baba",
          label: `Email for approval (${item.status})`,
          lines: [`To: ${item.to}`, `Subject: ${item.subject}`, item.body, ...(item.resultText ? [`Result: ${item.resultText}`] : [])],
        };
      case "tool_approval":
        return {
          ...base,
          who: "baba",
          label: `Approval for ${item.toolName} (${item.status})`,
          lines: [item.summary, ...(item.trustedUntil !== undefined ? [`Trusted until: ${item.trustedUntil ?? "removed by hand"}`] : [])],
        };
      case "deploy_progress": {
        const p = item.progress;
        return {
          ...base,
          who: "app",
          label: `Vercel deploy of ${p.project}${p.production ? " (live)" : " (preview)"}: ${p.phase}`,
          lines: [...(p.url ? [`Address: ${p.url}`] : []), ...(p.message ? [`Message: ${p.message}`] : []), ...p.lines.slice(-10)],
          tone: p.phase === "failed" || p.phase === "timeout" ? "danger" : undefined,
        };
      }
      case "copy_progress": {
        const p = item.progress;
        return {
          ...base,
          who: "app",
          label: `Website copy of ${p.site}: ${p.phase}`,
          lines: [`${p.pages} of up to ${p.maxPages} pages, ${p.files} of ${p.filesTotal} files${p.missing ? `, ${p.missing} missing` : ""}`, ...(p.message ? [`Message: ${p.message}`] : [])],
          tone: p.phase === "failed" ? "danger" : undefined,
        };
      }
      case "error":
        return { ...base, who: "app", label: "Error", text: item.text, tone: "danger" };
      case "connect_request":
        return { ...base, who: "baba", label: `Connect ${item.service} (${item.status})`, lines: [item.reason, ...(item.account ? [`Account: ${item.account}`] : [])] };
      case "google_app_request":
        return {
          ...base,
          who: "baba",
          label: `Set up the workspace's own Google app (${item.status}${item.connectStatus ? `, ${item.connectStatus}` : ""})`,
          lines: [item.reason, ...(item.account ? [`Account: ${item.account}`] : [])],
        };
      case "key_request":
        return { ...base, who: "baba", label: `API key box: ${item.serviceName} (${item.status})`, lines: [`For ${item.apiHost}`, item.instructions] };
      case "oauth_app_request":
        return {
          ...base,
          who: "baba",
          label: `Set up the workspace's own ${item.serviceName} app (${item.status}${item.connectStatus ? `, ${item.connectStatus}` : ""})`,
          lines: [item.reason, ...(item.account ? [`Account: ${item.account}`] : [])],
        };
      case "db_request":
        return { ...base, who: "baba", label: `Connect a ${item.engine} database (${item.status})`, lines: [item.reason, ...(item.name ? [`Name: ${item.name}`] : [])] };
      case "hostinger_request":
        return { ...base, who: "baba", label: `Hostinger token box (${item.status})`, lines: [item.reason, ...(item.domains?.length ? [`Domains: ${item.domains.join(", ")}`] : [])] };
      case "github_request":
        return { ...base, who: "baba", label: `GitHub token box (${item.status})`, lines: [item.reason, ...(item.login ? [`Account: ${item.login}`] : [])] };
      case "whatsapp_request":
        return { ...base, who: "baba", label: `WhatsApp connect box (${item.status})`, lines: [item.reason, ...(item.number ? [`Number: ${item.number}`] : [])] };
      case "cloudflare_request":
        return { ...base, who: "baba", label: `Cloudflare token box (${item.status})`, lines: [item.reason, ...(item.account ? [`Account: ${item.account}`] : [])] };
      case "n8n_request":
        return { ...base, who: "baba", label: `n8n ${item.credential ? `app login (${item.credential.type})` : "connect"} box (${item.status})`, lines: [item.reason, ...(item.saved ? [`Saved: ${item.saved}`] : [])] };
      case "heyreach_request":
        return {
          ...base,
          who: "baba",
          label: `HeyReach ${item.linkedin ? `LinkedIn ${item.linkedin.mode}` : item.org ? "organisation key" : "key"} box (${item.status})`,
          lines: [item.reason, ...(item.accounts?.length ? [`Accounts: ${item.accounts.join(", ")}`] : [])],
        };
      case "vercel_request":
        return {
          ...base,
          who: "baba",
          label: `Vercel ${item.mode === "env" ? `settings for ${item.project ?? "a project"}` : "token box"} (${item.status})`,
          // Setting names only: their values are never shown here
          lines: [item.reason, ...(item.variables?.length ? [`Settings: ${item.variables.map((v) => v.key).join(", ")}`] : []), ...(item.account ? [`Account: ${item.account}`] : [])],
        };
      case "choices":
        return {
          ...base,
          who: "baba",
          label: item.question || "Pick one",
          lines: item.options.map((o, i) => `${i + 1}. ${o.title}${o.description ? ` — ${o.description}` : ""}${item.chosen === i ? " (chosen)" : ""}`),
        };
      case "budget_paused":
        return { ...base, who: "app", label: item.status === "paused" ? "Paused at the chat's spending cap" : "Resumed after the spending cap", tone: item.status === "paused" ? "warning" : undefined };
      case "handover":
        return {
          ...base,
          who: "app",
          label: item.direction === "out" ? `Continued in a fresh chat: ${item.otherTitle}` : `Continued from: ${item.otherTitle}`,
          text: item.summary,
          lines: item.files?.length ? [`Files carried: ${item.files.join(", ")}`] : undefined,
        };
      case "task_time":
        return { ...base, who: "app", label: `Took ${formatDuration(Math.max(0, Math.round((item.finishedAt - item.startedAt) / 1000)))} (${item.outcome})` };
      default: {
        // A new kind of item: shown by its type, so nothing is silently left out
        const unknown = item as { type?: string };
        return { ...base, who: "app", label: `(${unknown.type ?? "unknown item"})` };
      }
    }
  });
}

/** Downloads a file Baba made in a workspace (platform admins only; see /api/admin/files). */
export function adminFileUrl(fileId: string, conversationId: string) {
  return `/api/admin/files/${encodeURIComponent(fileId)}?conversation=${encodeURIComponent(conversationId)}`;
}

/** Names whose values are never shown, even in the raw view. */
const SECRET_KEYS = new Set(["token", "value"]);

/** The chat's raw items for the admin's "raw data" view, without signed tokens or setting values. */
export function withoutTokens(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTokens);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.has(k) ? "(hidden)" : withoutTokens(v)]));
  }
  return value;
}
