import { monthLabel, previousMonth } from "./time";

/**
 * The words of the monthly "what Baba did" report, from numbers already counted (no database
 * here, so it can be tested on its own). monthly.ts does the counting and the sending.
 */

export type MonthTask = {
  status: string;
  cost_cents: number | null;
  workflow_id: string | null;
  request: string;
  finished_at: string | null;
  agents: string[] | null;
};

export type MonthCounts = {
  workspaceName: string;
  /** First day of the month the report is about (YYYY-MM-01). */
  month: string;
  tasks: MonthTask[];
  /** The month before, to compare with. */
  previous: { tasks: number; cents: number };
  /** Actions people approved during the month. */
  approvals: number;
  formReplies: number;
  filesMade: number;
  sitesPublished: number;
  deploys: number;
};

export type ReportSection = { title: string; lines: string[] };
export type MonthlyReport = { heading: string; sections: ReportSection[]; summary: string };

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (text: string, max = 80) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** "November" for 2026-11-01, and the month before it. */
function monthNames(month: string) {
  return { name: monthLabel(month).split(" ")[0], before: monthLabel(previousMonth(month)).split(" ")[0] };
}

export function summarizeMonth(input: MonthCounts): MonthlyReport {
  const { tasks } = input;
  const { name, before } = monthNames(input.month);
  const done = tasks.filter((t) => t.status === "succeeded");
  const failed = tasks.filter((t) => t.status === "failed");
  const cents = tasks.reduce((sum, t) => sum + (t.cost_cents ?? 0), 0);
  const workflowRuns = tasks.filter((t) => t.workflow_id).length;

  const overview: string[] = tasks.length
    ? [`${plural(tasks.length, "task")}: ${done.length} finished${failed.length ? `, ${failed.length} didn't finish` : ""}.`, `Spent ${money(cents)} on Baba's work.`]
    : [`No tasks in ${name}.`];
  if (workflowRuns) overview.push(`${plural(workflowRuns, "workflow run")} on schedule or by trigger.`);
  if (input.approvals) overview.push(`${plural(input.approvals, "action")} you approved.`);
  if (input.filesMade) overview.push(`${plural(input.filesMade, "file")} made (documents, spreadsheets and more).`);
  if (input.sitesPublished) overview.push(`${plural(input.sitesPublished, "website")} published.`);
  if (input.deploys) overview.push(`${plural(input.deploys, "deploy")} to Vercel.`);
  if (input.formReplies) overview.push(`${plural(input.formReplies, "new form reply", "new form replies")} on your websites.`);

  const sections: ReportSection[] = [{ title: "What got done", lines: overview }];

  if (input.previous.tasks) {
    sections.push({
      title: `Compared with ${before}`,
      lines: [`Tasks: ${tasks.length} (${before}: ${input.previous.tasks}).`, `Spent: ${money(cents)} (${before}: ${money(input.previous.cents)}).`],
    });
  }

  // Baba is on every task, so only the specialists are counted
  const helpers = new Map<string, number>();
  for (const t of tasks) for (const agent of new Set(t.agents ?? [])) if (agent !== "Baba") helpers.set(agent, (helpers.get(agent) ?? 0) + 1);
  if (helpers.size) {
    const top = [...helpers].sort((a, b) => b[1] - a[1]).slice(0, 3);
    sections.push({ title: "Busiest helpers", lines: top.map(([agent, n]) => `${agent}: ${plural(n, "task")}`) });
  }

  const costly = tasks.filter((t) => (t.cost_cents ?? 0) > 0).sort((a, b) => (b.cost_cents ?? 0) - (a.cost_cents ?? 0)).slice(0, 3);
  if (costly.length) sections.push({ title: "Where the money went", lines: costly.map((t) => `${money(t.cost_cents ?? 0)}: ${clip(t.request)}`) });

  if (failed.length) sections.push({ title: "Didn't finish", lines: failed.slice(0, 3).map((t) => clip(t.request)) });

  return { heading: `What Baba did in ${input.workspaceName}: ${monthLabel(input.month)}`, sections, summary: overview[0] };
}
