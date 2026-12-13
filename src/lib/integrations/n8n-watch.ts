import type { Execution, WorkflowSummary } from "./n8n-api";
import { errorText } from "./n8n-workflow";

/**
 * Watching the workspace's n8n for automations that broke: switched-on workflows whose latest
 * run failed. Used by the "Baba noticed" cards and the morning briefing. Pure, for tests.
 */

export type FailedWorkflow = { workflowId: string; name: string; failedRunIds: string[]; lastFailedAt: string; reason?: string };

const FAILED = new Set(["error", "crashed"]);
/** Runs started by hand in the editor or by a test (Baba's included) aren't the automation running by itself. */
const isTest = (e: Execution) => e.mode === "manual";

/** The newest run that wasn't a test, from a newest-first list. */
export function latestRealRun(runs: Execution[]): Execution | undefined {
  return runs.find((e) => !isTest(e));
}
const isOn = (w: WorkflowSummary) => Boolean(w.active || w.activeVersionId);
const time = (e: Execution) => Date.parse(String(e.startedAt ?? e.stoppedAt ?? "")) || 0;

/**
 * Per workflow: its failures since `since`, when it is switched on and its latest run (from `latest`,
 * else its newest failure) failed. A later good run means it was already sorted. Newest first.
 */
export function failedWorkflows(errors: Execution[], latest: Map<string, Execution>, workflows: WorkflowSummary[], since: number): FailedWorkflow[] {
  const byId = new Map(workflows.map((w) => [w.id, w]));
  const groups = new Map<string, Execution[]>();
  for (const e of errors) {
    if (!e.workflowId || !FAILED.has(String(e.status)) || isTest(e) || time(e) < since) continue;
    groups.set(e.workflowId, [...(groups.get(e.workflowId) ?? []), e]);
  }
  const found: FailedWorkflow[] = [];
  for (const [id, runs] of groups) {
    const wf = byId.get(id);
    if (!wf || !isOn(wf)) continue;
    runs.sort((a, b) => time(b) - time(a));
    const newest = latest.get(id) ?? runs[0];
    if (!FAILED.has(String(newest.status))) continue;
    found.push({ workflowId: id, name: wf.name, failedRunIds: runs.map((r) => String(r.id)), lastFailedAt: String(runs[0].startedAt ?? runs[0].stoppedAt ?? "") });
  }
  return found.sort((a, b) => Date.parse(b.lastFailedAt) - Date.parse(a.lastFailedAt));
}

const clip = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** Which step failed and what n8n said, in one short line ("" when the run kept no details). */
export function failureReason(execution: Record<string, unknown>): string {
  const result = (execution.data as { resultData?: { runData?: Record<string, { executionStatus?: string; error?: unknown }[]>; error?: unknown } } | undefined)?.resultData;
  if (!result) return "";
  for (const [name, runs] of Object.entries(result.runData ?? {})) {
    const last = runs[runs.length - 1];
    if (!last) continue;
    const error = errorText(last.error);
    if (error || last.executionStatus === "error") return clip(`"${name}": ${error || "failed"}`, 160);
  }
  return clip(errorText(result.error), 160);
}

/** The morning briefing's part: one line per broken automation (at most five). */
export function failuresSection(failed: FailedWorkflow[]) {
  if (!failed.length) return null;
  const n = failed.length;
  const lines = [`${n} switched-on workflow${n === 1 ? "" : "s"} failed in the last 24 hours${n > 5 ? " (first 5 below)" : ""}:`];
  for (const f of failed.slice(0, 5)) {
    const times = f.failedRunIds.length === 1 ? "once" : `${f.failedRunIds.length} times`;
    lines.push(`${clip(f.name, 60)}: failed ${times}.${f.reason ? ` Last: ${f.reason}` : ""}`);
  }
  lines.push('Ask Baba "fix my n8n workflow": it reads the failed run, explains it and shows a fix for your OK.');
  return { title: "n8n automations", lines };
}
