import { writableWorkflow, type Catalog, type N8nNode, type N8nWorkflow } from "./n8n-workflow";

/**
 * Safe test runs: a temporary copy of a workflow where every step that sends or changes something
 * (Slack, email, adding a row, a POST request, waiting, running another workflow...) is swapped for an
 * "Edit Fields" stand-in with the same name and links. The stand-in fills in the original step's settings
 * (n8n works out their {{ expressions }} from the test data), so the run shows exactly what would have
 * been sent, and nothing is. Triggers, logic steps (If, Set, Code, Merge...) and steps that only read
 * (an operation like get, getAll, search, read, or a GET request) still run. An AI agent's tools that act
 * (send an email, post a message) are removed from the copy; its model and harmless tools stay.
 * No "server-only": unit tests use it.
 */

export type StandIn = { name: string; app: string };

/** Logic and data steps that don't reach outside n8n (short type names, lower case). */
const KEEP = new Set([
  "set", "if", "switch", "merge", "filter", "code", "function", "functionitem", "itemlists", "splitinbatches", "splitout",
  "aggregate", "sort", "limit", "removeduplicates", "renamekeys", "datetime", "crypto", "html", "markdown", "xml", "noop",
  "stickynote", "comparedatasets", "summarize", "respondtowebhook", "converttofile", "extractfromfile", "editimage",
  "executiondata", "debughelper", "stopanderror",
]);
/** An AI agent's tools that only look things up or work things out. */
const SAFE_TOOLS = new Set(["toolcalculator", "toolthink", "toolwikipedia", "toolserpapi", "toolwolframalpha", "toolcode", "toolvectorstore"]);
const READ_OPERATION = /^(get|read|search|list|lookup|find|fetch|download)/i;
const TRIGGER_TYPE = /(trigger|webhook)$/i;
const MAX_FIELDS = 25;

const shortType = (type: string) => (type.split(".").pop() ?? type).toLowerCase();
const isTrigger = (node: N8nNode, catalog: Catalog | null) => catalog?.get(node.type)?.trigger ?? TRIGGER_TYPE.test(node.type);
const isAi = (type: string) => type.startsWith("@n8n/n8n-nodes-langchain.");

/** "n8n-nodes-base.googleSheets" → "Google Sheets", plus the operation when it has one. */
function appName(node: N8nNode, catalog: Catalog | null) {
  const raw = node.type.split(".").pop() ?? node.type;
  const name = catalog?.get(node.type)?.displayName ?? raw.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
  const op = node.parameters?.operation;
  return typeof op === "string" && op ? `${name} (${op})` : name;
}

function sends(node: N8nNode, catalog: Catalog | null) {
  if (node.disabled || isTrigger(node, catalog) || isAi(node.type)) return false;
  const short = shortType(node.type);
  if (KEEP.has(short)) return false;
  if (short === "httprequest") {
    const method = node.parameters?.method ?? node.parameters?.requestMethod ?? "GET";
    return String(method).toUpperCase() !== "GET";
  }
  const op = node.parameters?.operation;
  return !(typeof op === "string" && READ_OPERATION.test(op));
}

/** The settings of a step as flat "a.b.c" → text fields (expressions kept, so n8n fills them in). */
function fields(parameters: Record<string, unknown>) {
  const out: [string, string][] = [];
  const walk = (value: unknown, path: string) => {
    if (out.length >= MAX_FIELDS) return;
    if (value === null || value === undefined || value === "") return;
    if (Array.isArray(value)) out.push([path, JSON.stringify(value)]);
    else if (typeof value === "object") for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, path ? `${path}.${k}` : k);
    else out.push([path, String(value)]);
  };
  walk(parameters ?? {}, "");
  return out;
}

function standInNode(node: N8nNode, app: string): N8nNode {
  const assignments = [["would_send_with", app] as [string, string], ...fields(node.parameters)].map(([name, value]) => ({ id: crypto.randomUUID(), name, value, type: "string" }));
  return {
    id: node.id,
    name: node.name,
    type: "n8n-nodes-base.set",
    typeVersion: 3.4,
    position: node.position ?? [0, 0],
    parameters: { mode: "manual", includeOtherFields: false, assignments: { assignments }, options: {} },
  };
}

/** The AI tools hooked to an agent that act on something (they're removed from the copy). */
function actingTools(wf: N8nWorkflow) {
  const out = new Set<string>();
  for (const [from, kinds] of Object.entries(wf.connections ?? {})) {
    if (!kinds?.ai_tool) continue;
    const node = wf.nodes.find((n) => n.name === from);
    if (!node || node.disabled) continue;
    const short = shortType(node.type);
    if (SAFE_TOOLS.has(short)) continue;
    if (short === "toolhttprequest" || short === "httprequesttool") {
      const method = node.parameters?.method ?? "GET";
      if (String(method).toUpperCase() === "GET") continue;
    }
    out.add(from);
  }
  return out;
}

/** A copy to save and test: sending steps swapped for stand-ins, acting AI tools removed, no error workflow. */
export function safeCopy(wf: N8nWorkflow, catalog: Catalog | null): { workflow: N8nWorkflow; standIns: StandIn[]; removed: StandIn[] } {
  const base = JSON.parse(JSON.stringify(writableWorkflow(wf))) as N8nWorkflow;
  const drop = actingTools(base);
  const standIns: StandIn[] = [];
  const removed: StandIn[] = [];
  const nodes: N8nNode[] = [];
  for (const node of base.nodes) {
    const app = appName(node, catalog);
    if (drop.has(node.name)) {
      removed.push({ name: node.name, app });
      continue;
    }
    if (sends(node, catalog)) {
      standIns.push({ name: node.name, app });
      nodes.push(standInNode(node, app));
    } else nodes.push(node);
  }
  const connections = Object.fromEntries(Object.entries(base.connections ?? {}).filter(([from]) => !drop.has(from)));
  const settings = { ...(base.settings ?? {}) };
  delete settings.errorWorkflow;
  return { workflow: { name: `[Baba safe test] ${wf.name}`.slice(0, 128), nodes, connections, settings }, standIns, removed };
}

type RunData = Record<string, unknown[]>;
const clip = (text: string, max = 300) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** One line per stand-in: what it would have sent (from its output in the run), or that it didn't run. */
export function wouldHaveSent(runData: RunData, standIns: StandIn[]): string[] {
  return standIns.map(({ name, app }) => {
    const runs = runData[name] as { data?: { main?: { json?: Record<string, unknown> }[][] } }[] | undefined;
    if (!runs?.length) return `${app} "${name}" didn't run (the test didn't reach it).`;
    const items = (runs[runs.length - 1]?.data?.main ?? []).flat();
    if (!items.length) return `${app} "${name}" ran with no items, so it would have sent nothing.`;
    const describe = (json: Record<string, unknown> = {}) =>
      Object.entries(json)
        .filter(([k]) => k !== "would_send_with")
        .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
        .join(" · ");
    const shown = clip(items.slice(0, 2).map((i) => describe(i.json)).join(" | "));
    return items.length > 1 ? `${app} "${name}" would have sent ${items.length} times, e.g.: ${shown}` : `${app} "${name}" would have sent: ${shown}`;
  });
}
