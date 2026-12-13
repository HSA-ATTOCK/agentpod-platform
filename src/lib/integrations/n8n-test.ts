import { N8nError, type Execution, type N8nApi } from "./n8n-api";
import { safeCopy, wouldHaveSent } from "./n8n-safe";
import { leafNodes, summarizeExecution, testCopy, triggerNodes, triggerRunData, type Catalog, type N8nWorkflow } from "./n8n-workflow";

/**
 * A test run of a saved n8n workflow with sample data, as if its trigger had just fired with it.
 *
 * Newer n8n (with the run API): one run per branch end, each given the earlier runs' output so steps
 * the branches share run once. Older n8n: a temporary copy whose trigger is a test webhook is saved,
 * switched on, called with the data, read, then switched off and deleted.
 *
 * The workflow's steps really run (an email step sends the email), which is why Baba asks first.
 * A safe test runs a temporary copy instead, whose sending steps are stand-ins (see n8n-safe.ts), and
 * reports what they would have sent; the copy is deleted afterwards.
 * No "server-only": unit tests use a fake n8n and no waiting.
 */

type Deps = { api: N8nApi; catalog: Catalog | null; sleep?: (ms: number) => Promise<void>; maxWaitMs?: number; makePath?: () => string };
type RunData = Record<string, unknown[]>;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const FINISHED = new Set(["success", "error", "crashed", "canceled"]);

async function finished(deps: Deps, id: string) {
  const sleep = deps.sleep ?? wait;
  const deadline = Date.now() + (deps.maxWaitMs ?? 120_000);
  let execution: Execution = await deps.api.getExecution(id);
  let tries = 0;
  while (!FINISHED.has(String(execution.status)) && !(execution.status === "waiting" && execution.stoppedAt) && Date.now() < deadline && tries < 200) {
    tries++;
    await sleep(2000);
    execution = await deps.api.getExecution(id);
  }
  return execution;
}

const runDataOf = (execution: Execution) => ((execution.data as { resultData?: { runData?: RunData } } | undefined)?.resultData?.runData ?? {}) as RunData;

/** The steps that come after `from` (to find which branch ends a trigger leads to). */
function reachable(wf: N8nWorkflow, from: string) {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const name = queue.shift()!;
    for (const outputs of Object.values(wf.connections?.[name] ?? {})) {
      for (const list of outputs ?? []) {
        for (const link of list ?? []) {
          if (link && !seen.has(link.node)) {
            seen.add(link.node);
            queue.push(link.node);
          }
        }
      }
    }
  }
  return seen;
}

export type TestResult = { ok: boolean; text: string; executionIds: string[]; how: "run" | "copy"; safe?: boolean };

export async function testWorkflow(deps: Deps, workflowId: string, sample: unknown, triggerName?: string, opts: { safe?: boolean } = {}): Promise<TestResult> {
  const wf = await deps.api.getWorkflow(workflowId);
  if (!opts.safe) return runTest(deps, wf, workflowId, sample, triggerName);
  const { workflow, standIns, removed } = safeCopy(wf, deps.catalog);
  const copy = await deps.api.createWorkflow(workflow);
  try {
    const result = await runTest(deps, { ...workflow, id: copy.id }, copy.id, sample, triggerName);
    const runData = result.runData ?? {};
    const head = [
      "Safe test: nothing was sent. Baba ran a temporary copy (now deleted) where the steps that send or change things were stand-ins showing what they would have sent; steps that only read data really ran.",
      standIns.length ? `Stand-ins for: ${standIns.map((s) => `${s.app} "${s.name}"`).join(", ")}.` : "Nothing in this workflow sends or changes anything, so it ran as it is.",
      removed.length ? `Left out of the AI step for this test (they act on things): ${removed.map((s) => `${s.app} "${s.name}"`).join(", ")}.` : "",
      standIns.length ? `What would have been sent:\n${wouldHaveSent(runData, standIns).map((l) => `- ${l}`).join("\n")}` : "",
    ].filter(Boolean);
    return { ok: result.ok, text: `${head.join("\n")}\n${result.text}`, executionIds: result.executionIds, how: result.how, safe: true };
  } finally {
    await deps.api.deleteWorkflow(copy.id).catch(() => undefined);
  }
}

async function runTest(deps: Deps, wf: N8nWorkflow, workflowId: string, sample: unknown, triggerName?: string): Promise<TestResult & { runData?: RunData }> {
  const triggers = triggerNodes(wf, deps.catalog);
  const trigger = triggerName ? wf.nodes.find((n) => n.name === triggerName) : triggers[0];
  if (!trigger) throw new Error(triggerName ? `There's no step called "${triggerName}" in this workflow.` : "This workflow has no trigger to start the test from.");
  const after = reachable(wf, trigger.name);
  const ends = leafNodes(wf).filter((name) => after.has(name));
  const destinations = ends.length ? ends : [trigger.name];

  let runData: RunData = triggerRunData(trigger.name, sample, trigger.type) as RunData;
  const ids: string[] = [];
  let last: Execution | null = null;
  try {
    for (const nodeName of destinations) {
      const { executionId } = await deps.api.runWorkflow(workflowId, { runData, destinationNode: { nodeName, mode: "inclusive" } });
      ids.push(executionId);
      last = await finished(deps, executionId);
      runData = { ...runData, ...runDataOf(last) };
      if (!FINISHED.has(String(last.status)) || last.status !== "success") break;
    }
  } catch (error) {
    // No run API on this n8n (older than the run API): test with a temporary copy instead
    if (error instanceof N8nError && (error.status === 404 || error.status === 405) && !ids.length) return testWithCopy(deps, wf, sample);
    throw error;
  }
  const merged: Execution = { ...(last ?? { id: "?" }), data: { resultData: { ...((last?.data as { resultData?: object } | undefined)?.resultData ?? {}), runData } } };
  const summary = summarizeExecution(merged, wf);
  const note = destinations.length > 1 ? `\n(Ran in ${ids.length} parts, one per branch end: ${ids.join(", ")}.)` : "";
  return { ok: summary.ok, text: summary.text + note, executionIds: ids, how: "run", runData };
}

async function testWithCopy(deps: Deps, wf: N8nWorkflow, sample: unknown): Promise<TestResult & { runData?: RunData }> {
  const path = deps.makePath?.() ?? `baba-test-${crypto.randomUUID()}`;
  const copy = await deps.api.createWorkflow(testCopy(wf, path, deps.catalog));
  const note =
    "\n(This n8n is older than its run API, so Baba tested a temporary copy whose trigger was a test webhook; the copy is deleted. The test data arrived under body, as a webhook's does: steps that read the original trigger's fields directly may show empty values in this test only.)";
  try {
    await deps.api.publish(copy.id);
    const status = await deps.api.callWebhook(path, sample);
    if (status >= 400) throw new Error(`n8n refused the test call (${status}). Its webhook address may differ from the n8n address (WEBHOOK_URL setting).`);
    const sleep = deps.sleep ?? wait;
    let found: Execution | undefined;
    for (let i = 0; i < 30 && !found; i++) {
      found = (await deps.api.listExecutions({ workflowId: copy.id, limit: 1 })).data[0];
      if (!found) await sleep(2000);
    }
    if (!found) return { ok: false, text: "The test copy was called but n8n recorded no run (its settings may not save executions).", executionIds: [], how: "copy" };
    const execution = await finished(deps, found.id);
    const summary = summarizeExecution(execution, wf);
    return { ok: summary.ok, text: summary.text + note, executionIds: [found.id], how: "copy", runData: runDataOf(execution) };
  } finally {
    await deps.api.unpublish(copy.id).catch(() => undefined);
    await deps.api.deleteWorkflow(copy.id).catch(() => undefined);
  }
}
