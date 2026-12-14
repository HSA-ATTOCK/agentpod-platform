import type { AnswerBlock, ChatItem, TaskStepStatus } from "@/types/chat";

/**
 * Replay links: a public, read-only page that replays a chat step by step. This file decides what
 * such a page may show. It keeps the conversation (what was asked, the step names, Baba's replies,
 * the names of files made) and leaves out anything private or useless to a visitor: files
 * themselves and their links, connection and key boxes, approval details (who an email went to,
 * what it said), error text, paths on the agent's computer.
 * Kept free of server and icon imports so the page, the API and tests can all use it.
 */

export type ReplayItem =
  | { id: string; kind: "user"; text: string; files: number }
  | { id: string; kind: "steps"; title: string; steps: { label: string; agent?: string; status: TaskStepStatus }[] }
  | { id: string; kind: "reply"; text: string }
  | { id: string; kind: "files"; names: string[] }
  | { id: string; kind: "sources"; sources: { title: string; domain: string; url: string }[] }
  | { id: string; kind: "choices"; question: string; options: { title: string; description?: string; text?: string }[]; chosen?: number }
  | { id: string; kind: "note"; text: string }
  | { id: string; kind: "time"; seconds: number };

const MAX_TEXT = 20_000;

/** Paths on the agent's computer become just the file name; links to the app's own file downloads lose their address. */
export function scrub(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\((?:https?:\/\/[^)\s]*)?\/api\/[^)\s]*\)/g, "$1")
    .replace(/(?:\/mnt\/session|\/tmp)\/[^\s)`'"]*?([^/\s)`'"]+)(?=[\s)`'".,;:!?]|$)/g, "$1")
    .slice(0, MAX_TEXT);
}

/** A written answer's blocks as Markdown (the replay shows every reply the same way). */
export function answerToMarkdown(blocks: AnswerBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
          return `### ${block.text}`;
        case "paragraph":
          return block.text;
        case "list":
          return block.items.map((i) => `- ${i.lead ? `**${i.lead}** ` : ""}${i.text}`).join("\n");
        case "table": {
          const row = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
          return [row(block.columns), row(block.columns.map(() => "---")), ...block.rows.map(row)].join("\n");
        }
      }
    })
    .join("\n\n");
}

const safeUrl = (url: string) => /^https?:\/\//i.test(url);

/** What a public replay shows of a chat, in order. */
export function replayItems(items: ChatItem[]): ReplayItem[] {
  const out: ReplayItem[] = [];
  for (const item of items) {
    switch (item.type) {
      case "user":
        if (item.text.trim() || item.attachments.length) out.push({ id: item.id, kind: "user", text: scrub(item.text), files: item.attachments.length });
        break;
      case "progress":
        if (item.steps.length) {
          out.push({
            id: item.id,
            kind: "steps",
            title: item.title,
            steps: item.steps.map((s) => ({ label: scrub(s.label).slice(0, 200), ...(s.agent ? { agent: s.agent } : {}), status: s.status })),
          });
        }
        break;
      case "markdown":
      case "text":
        if (item.text.trim()) out.push({ id: item.id, kind: "reply", text: scrub(item.text) });
        break;
      case "answer":
        out.push({ id: item.id, kind: "reply", text: scrub(answerToMarkdown(item.blocks)) });
        break;
      case "file": {
        // Files in a row are shown as one list
        const last = out[out.length - 1];
        if (last?.kind === "files") last.names.push(item.file.name);
        else out.push({ id: item.id, kind: "files", names: [item.file.name] });
        break;
      }
      case "sources":
        out.push({ id: item.id, kind: "sources", sources: item.sources.filter((s) => safeUrl(s.url)).map((s) => ({ title: s.title, domain: s.domain, url: s.url })) });
        break;
      case "choices":
        out.push({
          id: item.id,
          kind: "choices",
          question: item.question,
          options: item.options.map((o) => ({ title: o.title, ...(o.description ? { description: o.description } : {}), ...(o.text ? { text: o.text } : {}) })),
          ...(item.chosen !== undefined ? { chosen: item.chosen } : {}),
        });
        break;
      case "approval":
      case "tool_approval":
        out.push({ id: item.id, kind: "note", text: item.status === "approved" ? "Asked for an OK before acting, and got it." : item.status === "rejected" ? "Asked for an OK before acting; it was turned down." : "Asked for an OK before acting." });
        break;
      case "connect_request":
      case "key_request":
      case "google_app_request":
      case "oauth_app_request":
      case "db_request":
      case "vercel_request":
      case "hostinger_request":
      case "github_request":
      case "whatsapp_request":
      case "cloudflare_request":
      case "heyreach_request":
      case "n8n_request":
        out.push({ id: item.id, kind: "note", text: "Asked to connect a service (in a secure box; nothing shown here)." });
        break;
      case "deploy_progress":
        out.push({
          id: item.id,
          kind: "note",
          text:
            item.progress.phase === "ready"
              ? `Put "${item.progress.project}" on Vercel.`
              : ["failed", "canceled", "timeout"].includes(item.progress.phase)
                ? `A Vercel deploy of "${item.progress.project}" didn't finish.`
                : `Deployed "${item.progress.project}" to Vercel.`,
        });
        break;
      case "copy_progress":
        if (item.progress.phase === "done") out.push({ id: item.id, kind: "note", text: `Made an exact copy of a website (${item.progress.pages} page${item.progress.pages === 1 ? "" : "s"}).` });
        break;
      case "task_time":
        if (item.finishedAt > item.startedAt) out.push({ id: item.id, kind: "time", seconds: Math.round((item.finishedAt - item.startedAt) / 1000) });
        break;
      // Left out: errors, spending-cap pauses, handovers between chats
      default:
        break;
    }
  }
  // Two notes in a row saying the same thing read as a stutter
  return out.filter((item, i) => !(item.kind === "note" && out[i - 1]?.kind === "note" && (out[i - 1] as { text: string }).text === item.text));
}

/** How long to wait before showing an item (ms at normal speed): longer texts stay a bit longer. */
export function replayDelay(item: ReplayItem): number {
  switch (item.kind) {
    case "user":
      return 900 + Math.min(1600, item.text.length * 12);
    case "steps":
      return 500 + item.steps.length * 450;
    case "reply":
      return 1200 + Math.min(3500, item.text.length * 6);
    default:
      return 900;
  }
}

/** "2 min 5 s" */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min${seconds % 60 ? ` ${seconds % 60} s` : ""}`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** A replay link's secret part: 32 url-safe characters (192 bits). */
export function newShareToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const SHARE_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
