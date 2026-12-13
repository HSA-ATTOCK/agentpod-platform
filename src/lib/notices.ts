/**
 * "Baba speaks up first": things Baba noticed in the workspace, each with a one-tap action
 * (start a chat with a ready-made request, or open the right page). The server gathers the
 * facts (src/app/api/baba/notices); this file words them and keeps track of what was dismissed.
 * Kept free of server and icon imports so tests can use it.
 */

export type NoticeKind = "heyreach_replies" | "deploy_failed" | "form_messages" | "approvals" | "task_failed" | "n8n_failed" | "weekly_summary";

export type Notice = {
  /** Stable for the same thing (e.g. "form_messages:<site id>"), so a dismissal sticks. */
  id: string;
  kind: NoticeKind;
  /** One key per event behind the notice (a form message id, a reply id...). New keys bring it back. */
  keys: string[];
  /** A name to show: the website, the Vercel project, the task. */
  subject?: string;
  /** Where the "open" action goes (a page in the app). */
  href?: string;
  /** An id the action needs (an n8n workflow id). */
  ref?: string;
  /** Newest event (ISO time), for ordering. */
  at: string;
};

export type NoticeView = {
  title: string;
  action: { label: string; prompt?: string; href?: string };
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const quote = (s?: string) => (s ? `"${s}"` : "");

/** What a notice says and does, given how many of its events are new. */
export function noticeView(notice: Notice, count: number): NoticeView {
  switch (notice.kind) {
    case "heyreach_replies":
      return {
        title: `${plural(count, "HeyReach reply", "HeyReach replies")} came in. Draft answers?`,
        action: {
          label: "Draft answers",
          prompt: "Read my unread HeyReach replies and draft a short, friendly answer to each one. Show me the drafts first; don't send anything until I say so.",
        },
      };
    case "deploy_failed":
      return {
        title: `The Vercel deploy of ${quote(notice.subject) || "your site"} failed. Retry?`,
        action: {
          label: "Retry",
          prompt: `The latest Vercel deploy of ${quote(notice.subject) || "my site"} failed. Find out why, fix it if you can, and deploy it again.`,
        },
      };
    case "form_messages":
      return {
        title: `${plural(count, "new form message")} on your website${notice.subject ? ` ${quote(notice.subject)}` : ""}.`,
        action: { label: "Read them", href: notice.href },
      };
    case "approvals":
      return {
        title: `${plural(count, "action is", "actions are")} waiting for your OK.`,
        action: { label: "Review", href: notice.href ?? "/approvals" },
      };
    case "task_failed":
      return {
        title: `A task stopped with an error: ${quote(notice.subject) || "an earlier task"}. Carry on?`,
        action: { label: "Open it", href: notice.href },
      };
    case "n8n_failed":
      return {
        title: `Your n8n workflow ${quote(notice.subject) || "(unnamed)"} failed${count > 1 ? ` ${count} times` : ""}. Fix it?`,
        action: {
          label: "Fix it",
          prompt: `My n8n workflow ${quote(notice.subject)} (workflow_id ${notice.ref}) has been failing. Read its latest failed run (n8n_read), explain in plain English what went wrong and why, and propose a fix. Show me exactly what you'd change and wait for my OK before saving; then test it and tell me whether it works now.`,
        },
      };
    case "weekly_summary":
      return {
        title: `Last week: ${notice.subject ?? "your tasks"}, ${notice.ref ?? "some time"} saved. See what Baba did?`,
        action: {
          label: "See the summary",
          prompt: "Show me last week's summary of what Baba did (weekly_summary): what got done, the time it saved me and what each task cost. Keep it short.",
        },
      };
  }
}

/** What was dismissed: for each notice id, the event keys the person had already seen. */
export type Dismissed = Record<string, string[]>;

export const DISMISSED_KEY = "baba.notices.dismissed";
const KEEP_KEYS = 200;

/** The notices to show, each with how many of its events are new, newest first. */
export function visibleNotices(notices: Notice[], dismissed: Dismissed): { notice: Notice; count: number }[] {
  return notices
    .map((notice) => {
      const seen = new Set(dismissed[notice.id] ?? []);
      return { notice, count: notice.keys.filter((k) => !seen.has(k)).length };
    })
    .filter((n) => n.count > 0)
    .sort((a, b) => Date.parse(b.notice.at) - Date.parse(a.notice.at));
}

/** Marks a notice's current events as seen (it comes back only when new ones arrive). */
export function dismiss(dismissed: Dismissed, notice: Notice): Dismissed {
  const keys = [...new Set([...(dismissed[notice.id] ?? []), ...notice.keys])].slice(-KEEP_KEYS);
  return { ...dismissed, [notice.id]: keys };
}

/** Reads the saved dismissals, ignoring anything malformed. */
export function parseDismissed(raw: string | null): Dismissed {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, keys]) => Array.isArray(keys))
        .map(([id, keys]) => [id, (keys as unknown[]).filter((k): k is string => typeof k === "string")]),
    );
  } catch {
    return {};
  }
}

/**
 * Failed Vercel deploys worth mentioning: per project, only when its newest deploy failed (a later
 * good deploy means it was already fixed).
 */
export function failedDeploys<T extends { project: string; status: string; created_at: string }>(rows: T[]): T[] {
  const newest = new Map<string, T>();
  for (const row of rows) {
    const known = newest.get(row.project);
    if (!known || Date.parse(row.created_at) > Date.parse(known.created_at)) newest.set(row.project, row);
  }
  return [...newest.values()].filter((row) => row.status === "failed" || row.status === "timeout");
}
