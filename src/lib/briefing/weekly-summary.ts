/**
 * The weekly "what Baba did" summary shown in chat: tasks, a rough estimate of the time saved and
 * what each task cost. Pure (no database), so it can be tested on its own; the weekly_summary
 * tool and the "Baba noticed" card do the counting.
 */

export type WeekTask = {
  status: string;
  cost_cents: number | null;
  workflow_id: string | null;
  request: string;
  agents: string[] | null;
};

export type WeekCounts = {
  workspaceName: string;
  /** Monday the week starts (YYYY-MM-DD, UTC). */
  start: string;
  tasks: WeekTask[];
  /** Actions people approved that week. */
  approvals: number;
  filesMade: number;
};

export type WeeklySummary = { heading: string; text: string; finished: number; minutes: number; cents: number };

/**
 * Rough minutes a person would have spent doing a finished task by hand, by the biggest helper on
 * it. An estimate, and said so wherever it's shown.
 */
const MINUTES: Record<string, number> = {
  "Website Builder": 120,
  "Mobile App Builder": 120,
  "UI/UX Designer": 60,
  "Research Analyst": 45,
  "Marketing & SEO": 45,
  Writer: 30,
  "Data Analyst": 30,
  "Finance Analyst": 30,
  "Legal & Policy Drafter": 30,
  "HR & Recruiting": 30,
  "Sales & Outreach": 30,
  "Social Media Manager": 30,
  "Customer Support": 30,
  "QA Reviewer": 30,
};
/** A task Baba did alone (answers, small changes). */
const BABA_ONLY = 15;
/** One run of a saved workflow (on a schedule or by trigger). */
const WORKFLOW_RUN = 5;

export function minutesSaved(task: WeekTask): number {
  if (task.status !== "succeeded") return 0;
  if (task.workflow_id) return WORKFLOW_RUN;
  return Math.max(BABA_ONLY, ...(task.agents ?? []).map((a) => MINUTES[a] ?? 0));
}

const DAY = 24 * 60 * 60 * 1000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The Monday-to-Monday week (UTC) `weeksAgo` weeks before the one `now` is in. */
export function weekRange(now: Date, weeksAgo: number) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const monday = today - ((now.getUTCDay() + 6) % 7) * DAY - weeksAgo * 7 * DAY;
  return { start: iso(monday), end: iso(monday + 7 * DAY) };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayLabel = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (text: string, max = 80) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** "about 2 hours 30 minutes", "about 15 minutes". */
export function timeText(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `about ${plural(m, "minute")}`;
  return `about ${plural(h, "hour")}${m ? ` ${plural(m, "minute")}` : ""}`;
}

export function summarizeWeek(input: WeekCounts): WeeklySummary {
  const { tasks } = input;
  const heading = `What Baba did in ${input.workspaceName}: week of ${dayLabel(input.start)}`;
  const done = tasks.filter((t) => t.status === "succeeded");
  const failed = tasks.filter((t) => t.status === "failed");
  const cents = tasks.reduce((sum, t) => sum + (t.cost_cents ?? 0), 0);
  const minutes = tasks.reduce((sum, t) => sum + minutesSaved(t), 0);
  if (!tasks.length) return { heading, text: `${heading}\n\nNo tasks that week.`, finished: 0, minutes: 0, cents: 0 };

  const lines = [`${plural(tasks.length, "task")}: ${done.length} finished${failed.length ? `, ${failed.length} didn't finish` : ""}.`];
  lines.push(`Time saved: ${timeText(minutes)} (an estimate of how long the finished tasks would take by hand).`);
  lines.push(`Spent ${money(cents)} in total: ${money(Math.round(cents / tasks.length))} per task on average${done.length ? `, ${money(Math.round(cents / done.length))} per finished task` : ""}.`);
  const workflowRuns = tasks.filter((t) => t.workflow_id).length;
  if (workflowRuns) lines.push(`${plural(workflowRuns, "workflow run")} on schedule or by trigger.`);
  if (input.approvals) lines.push(`${plural(input.approvals, "action")} you approved.`);
  if (input.filesMade) lines.push(`${plural(input.filesMade, "file")} made (documents, spreadsheets and more).`);

  const parts = [heading, lines.map((l) => `- ${l}`).join("\n")];

  // Baba is on every task, so only the specialists are counted
  const helpers = new Map<string, number>();
  for (const t of tasks) for (const agent of new Set(t.agents ?? [])) if (agent !== "Baba") helpers.set(agent, (helpers.get(agent) ?? 0) + 1);
  if (helpers.size) {
    const top = [...helpers].sort((a, b) => b[1] - a[1]).slice(0, 3);
    parts.push(`Busiest helpers:\n${top.map(([agent, n]) => `- ${agent}: ${plural(n, "task")}`).join("\n")}`);
  }
  const costly = tasks.filter((t) => (t.cost_cents ?? 0) > 0).sort((a, b) => (b.cost_cents ?? 0) - (a.cost_cents ?? 0)).slice(0, 3);
  if (costly.length) parts.push(`Costliest tasks:\n${costly.map((t) => `- ${money(t.cost_cents ?? 0)}: ${clip(t.request)}`).join("\n")}`);
  if (failed.length) parts.push(`Didn't finish:\n${failed.slice(0, 3).map((t) => `- ${clip(t.request)}`).join("\n")}`);

  return { heading, text: parts.join("\n\n"), finished: done.length, minutes, cents };
}
