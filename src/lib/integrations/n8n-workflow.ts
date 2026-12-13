/**
 * n8n workflows without the network: the instance address, the node catalog (from the instance's own
 * /types/nodes.json, so it matches the nodes really installed there), checking a workflow before it's
 * saved, filling in what n8n needs (ids, positions), the data a test run starts with, a test copy for
 * older n8n versions, and a readable summary of an execution. No "server-only": unit tests use it.
 */

export type N8nNode = {
  id?: string;
  name: string;
  type: string;
  typeVersion: number;
  position?: [number, number];
  parameters: Record<string, unknown>;
  credentials?: Record<string, { id?: string; name?: string }>;
  disabled?: boolean;
  webhookId?: string;
  [key: string]: unknown;
};
type Link = { node: string; type?: string; index?: number };
export type N8nConnections = Record<string, Record<string, (Link[] | null)[]>>;
export type N8nWorkflow = { id?: string; name: string; nodes: N8nNode[]; connections: N8nConnections; settings?: Record<string, unknown>; active?: boolean; [key: string]: unknown };

// ---- The instance address ----

/** The instance's base address from whatever the person copied: the editor's address, a workflow's, or the API's. */
export function n8nBaseUrl(raw: string) {
  const text = raw.trim();
  if (!text) throw new Error("Paste your n8n address, e.g. https://yourname.app.n8n.cloud");
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new Error("That isn't a web address. Paste your n8n address, e.g. https://yourname.app.n8n.cloud");
  }
  if (url.protocol !== "https:") throw new Error("Use your n8n's https:// address (the key must not travel unencrypted).");
  if (url.username || url.password) throw new Error("Leave the username and password out of the address: only the API key is needed.");
  const path = url.pathname.replace(/\/(api\/v\d+|home|workflow|workflows|signin|projects|credentials|executions|settings|webhook|webhook-test)(\/.*)?$/i, "").replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

// ---- The node catalog ----

type RawNode = Record<string, unknown>;
type Credential = { name: string; required: boolean; when: string | null };
export type CatalogEntry = { type: string; displayName: string; description: string; versions: number[]; trigger: boolean; credentials: Credential[] };
export type Catalog = Map<string, CatalogEntry>;

const versionsOf = (raw: unknown) => (Array.isArray(raw) ? raw : [raw]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
const strOf = (v: unknown) => (typeof v === "string" ? v : "");

/** "authentication = oAuth2" from a displayOptions.show block. */
function shownWhen(options: unknown) {
  const show = (options as { show?: Record<string, unknown> } | undefined)?.show;
  if (!show || typeof show !== "object") return null;
  const parts = Object.entries(show)
    .filter(([key]) => !key.startsWith("@"))
    .map(([key, values]) => `${key} = ${(Array.isArray(values) ? values : [values]).map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v))).join(" or ")}`);
  return parts.length ? parts.join(", ") : null;
}

/** The instance's nodes by type. The same type can be listed more than once (one entry per version range): they're merged. */
export function buildCatalog(raw: unknown): Catalog {
  const catalog: Catalog = new Map();
  if (!Array.isArray(raw)) return catalog;
  for (const item of raw as RawNode[]) {
    if (!item || typeof item !== "object" || typeof item.name !== "string" || !item.name) continue;
    const group = Array.isArray(item.group) ? item.group : [];
    const creds: Credential[] = (Array.isArray(item.credentials) ? item.credentials : [])
      .filter((c): c is RawNode => Boolean(c) && typeof (c as RawNode).name === "string")
      .map((c) => ({ name: c.name as string, required: c.required === true, when: shownWhen(c.displayOptions) }));
    const existing = catalog.get(item.name);
    if (existing) {
      existing.versions = [...new Set([...existing.versions, ...versionsOf(item.version)])].sort((a, b) => a - b);
      for (const c of creds) if (!existing.credentials.some((e) => e.name === c.name)) existing.credentials.push(c);
      continue;
    }
    catalog.set(item.name, {
      type: item.name,
      displayName: strOf(item.displayName) || item.name,
      description: strOf(item.description),
      versions: [...new Set(versionsOf(item.version))].sort((a, b) => a - b),
      trigger: group.includes("trigger"),
      credentials: creds,
    });
  }
  return catalog;
}

/** Nodes matching what the person wants to do, best first. */
export function findNodes(catalog: Catalog, query: string, limit = 15) {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  if (!words.length) return [];
  const scored: { entry: CatalogEntry; score: number }[] = [];
  for (const entry of catalog.values()) {
    const name = `${entry.displayName} ${entry.type.split(".").pop() ?? ""}`.toLowerCase();
    const about = entry.description.toLowerCase();
    let score = 0;
    for (const w of words) {
      if (name.includes(w)) score += 3;
      else if (about.includes(w)) score += 1;
    }
    if (score) scored.push({ entry, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.entry.displayName.localeCompare(b.entry.displayName))
    .slice(0, limit)
    .map(({ entry }) => entry);
}

const shortJson = (v: unknown, max = 60) => {
  const text = JSON.stringify(v) ?? "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

function describeProperty(p: RawNode, depth: number): string[] {
  const name = strOf(p.name);
  if (!name || p.type === "notice") return [];
  const bits = [strOf(p.type) || "?"];
  if (p.required === true) bits.push("required");
  if (p.default !== undefined && p.default !== "" && !(typeof p.default === "object" && p.default !== null && Object.keys(p.default).length === 0)) bits.push(`default ${shortJson(p.default)}`);
  let line = `${"  ".repeat(depth)}- ${name} (${bits.join(", ")})`;
  const options = Array.isArray(p.options) ? (p.options as RawNode[]) : [];
  const simple = options.filter((o) => o && "value" in o);
  if (simple.length) line += `: ${simple.slice(0, 40).map((o) => String(o.value)).join(" | ")}${simple.length > 40 ? " | …" : ""}`;
  const when = shownWhen(p.displayOptions);
  if (when) line += ` · shown when ${when}`;
  const about = strOf(p.description).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  if (about) line += ` · ${about.length > 120 ? `${about.slice(0, 120)}…` : about}`;
  const lines = [line];
  // Collections and fixed collections: their fields, one level down
  if (depth < 2) {
    for (const o of options) {
      if (o && !("value" in o)) {
        if (Array.isArray(o.values)) {
          // A fixed collection's group: its name, then its fields
          lines.push(`${"  ".repeat(depth + 1)}${strOf(o.name)}:`);
          for (const v of o.values as RawNode[]) lines.push(...describeProperty(v, depth + 2));
        } else if ("type" in o) {
          // A collection's field
          lines.push(...describeProperty(o, depth + 1));
        }
      }
    }
  }
  return lines;
}

const listedFor = (item: RawNode, version: number) => versionsOf(item.version).includes(version);

/**
 * A node's settings for one version (the newest by default), so parameters are written the way that
 * version expects them: names, types, options, defaults, and when each one shows.
 */
export function nodeDetails(raw: unknown, type: string, version?: number, maxChars = 24_000): string | null {
  if (!Array.isArray(raw)) return null;
  const entries = (raw as RawNode[]).filter((n) => n && n.name === type);
  if (!entries.length) return null;
  const all = [...new Set(entries.flatMap((e) => versionsOf(e.version)))].sort((a, b) => a - b);
  const wanted = version !== undefined && all.includes(version) ? version : all[all.length - 1];
  const entry = entries.find((e) => listedFor(e, wanted)) ?? entries[0];
  const creds = (Array.isArray(entry.credentials) ? (entry.credentials as RawNode[]) : []).map((c) => {
    const when = shownWhen(c.displayOptions);
    return `${strOf(c.name)}${when ? ` (when ${when})` : ""}`;
  });
  const lines = [
    `${strOf(entry.displayName) || type} (${type}), versions ${all.join(", ")}. Showing typeVersion ${wanted}.`,
    strOf(entry.description),
    Array.isArray(entry.group) && entry.group.includes("trigger") ? "This is a trigger (it starts the workflow)." : "",
    creds.length ? `Credentials: ${creds.join(", ")}` : "Credentials: none",
    "Parameters (put them in the node's parameters; leave out ones you keep at their default):",
    ...(Array.isArray(entry.properties) ? (entry.properties as RawNode[]) : []).flatMap((p) => describeProperty(p, 0)),
  ].filter(Boolean);
  const text = lines.join("\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…[cut off]` : text;
}

// ---- Checking a workflow ----

const TRIGGER_TYPE = /(trigger|webhook)$/i;

/** The workflow's triggers: from the catalog when there is one, otherwise by their type's name. */
export function triggerNodes(wf: N8nWorkflow, catalog: Catalog | null) {
  return wf.nodes.filter((n) => !n.disabled && (catalog?.get(n.type)?.trigger ?? TRIGGER_TYPE.test(n.type)));
}

function links(wf: N8nWorkflow) {
  const out: { from: string; to: string }[] = [];
  for (const [from, kinds] of Object.entries(wf.connections ?? {})) {
    for (const outputs of Object.values(kinds ?? {})) {
      for (const list of outputs ?? []) for (const link of list ?? []) if (link && typeof link.node === "string") out.push({ from, to: link.node });
    }
  }
  return out;
}

/** The last step of each branch (nothing comes after it). */
export function leafNodes(wf: N8nWorkflow) {
  const all = links(wf);
  const linked = new Set(all.flatMap((l) => [l.from, l.to]));
  return wf.nodes.filter((n) => !n.disabled && linked.has(n.name) && !all.some((l) => l.from === n.name)).map((n) => n.name);
}

/**
 * What would stop the workflow from saving or working (problems), and what looks odd (warnings).
 * With the instance's catalog it also checks each node is installed, its version exists and its
 * credential is one that node takes.
 */
export function checkWorkflow(wf: N8nWorkflow, catalog: Catalog | null) {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (typeof wf.name !== "string" || !wf.name.trim()) problems.push("The workflow needs a name.");
  const nodes = Array.isArray(wf.nodes) ? wf.nodes : [];
  if (!nodes.length) {
    problems.push("The workflow has no steps.");
    return { problems, warnings };
  }
  const names = new Set<string>();
  for (const n of nodes) {
    if (typeof n.name !== "string" || !n.name.trim()) {
      problems.push("Every step needs a name.");
      continue;
    }
    if (names.has(n.name)) problems.push(`Two steps are called "${n.name}": names must be different.`);
    names.add(n.name);
    if (typeof n.type !== "string" || !n.type) problems.push(`"${n.name}" has no type (e.g. n8n-nodes-base.slack).`);
    if (typeof n.typeVersion !== "number" || !Number.isFinite(n.typeVersion)) problems.push(`"${n.name}" needs a typeVersion (a number, e.g. 2.2).`);
    if (n.parameters !== undefined && (typeof n.parameters !== "object" || n.parameters === null || Array.isArray(n.parameters))) problems.push(`"${n.name}": parameters must be an object.`);
    for (const [kind, cred] of Object.entries(n.credentials ?? {})) {
      if (!cred || typeof cred.id !== "string" || !cred.id) problems.push(`"${n.name}": its ${kind} credential needs the credential's id (n8n_read what: credentials lists them).`);
    }
    const entry = catalog?.get(n.type);
    if (catalog && typeof n.type === "string" && n.type) {
      if (!entry) {
        problems.push(`"${n.name}" uses ${n.type}, which isn't installed on this n8n. Find the right node with n8n_nodes action: search.`);
        continue;
      }
      if (typeof n.typeVersion === "number" && entry.versions.length && !entry.versions.includes(n.typeVersion)) {
        problems.push(`"${n.name}" uses version ${n.typeVersion} of ${n.type}, but this n8n has ${entry.versions.join(", ")}. Use one of those (the newest unless there's a reason).`);
      }
      const given = Object.keys(n.credentials ?? {});
      const allowed = entry.credentials.map((c) => c.name);
      for (const kind of given) {
        if (allowed.length && !allowed.includes(kind)) problems.push(`"${n.name}" uses a ${kind} credential, but ${n.type} takes ${allowed.join(", ")}.`);
      }
      if (!n.disabled && !given.length && entry.credentials.some((c) => c.required)) {
        problems.push(`"${n.name}" needs a credential (${entry.credentials.filter((c) => c.required).map((c) => c.name).join(" or ")}). Use one the user has (n8n_read what: credentials) or ask for one with n8n_credential_request.`);
      }
    }
  }
  for (const { from, to } of links(wf)) {
    if (!names.has(from)) problems.push(`The connections mention "${from}", but "${from}" isn't a step.`);
    else if (!names.has(to)) problems.push(`"${from}" connects to "${to}", but there's no step called "${to}".`);
  }
  if (!triggerNodes(wf, catalog).length) problems.push("The workflow has no trigger (what starts it: a schedule, a webhook, a form, an app event…).");
  const linked = new Set(links(wf).flatMap((l) => [l.from, l.to]));
  if (nodes.length > 1) {
    for (const n of nodes) if (!n.disabled && n.type !== "n8n-nodes-base.stickyNote" && !linked.has(n.name)) warnings.push(`"${n.name}" isn't connected to anything, so it never runs.`);
  }
  if (!catalog) warnings.push("This n8n's node list couldn't be read, so node types and versions weren't checked: the test run will show any that are wrong.");
  return { problems, warnings };
}

// ---- Getting it ready for n8n ----

/** Ids, positions (left to right, branches below each other), webhook ids and the v1 run order. Existing values stay. */
export function prepareWorkflow(input: N8nWorkflow): N8nWorkflow {
  const wf: N8nWorkflow = JSON.parse(JSON.stringify(input));
  const all = links(wf);
  const depth = new Map<string, number>();
  const starts = wf.nodes.filter((n) => !all.some((l) => l.to === n.name)).map((n) => n.name);
  const queue = starts.map((name) => ({ name, d: 0 }));
  while (queue.length) {
    const { name, d } = queue.shift()!;
    if ((depth.get(name) ?? -1) >= d || d > wf.nodes.length) continue;
    depth.set(name, d);
    for (const l of all) if (l.from === name) queue.push({ name: l.to, d: d + 1 });
  }
  const rows = new Map<number, number>();
  for (const n of wf.nodes) {
    n.id ||= crypto.randomUUID();
    n.parameters ??= {};
    if (/webhook$|formTrigger$/i.test(n.type) && !n.webhookId) n.webhookId = crypto.randomUUID();
    if (!Array.isArray(n.position) || n.position.length !== 2) {
      const d = depth.get(n.name) ?? 0;
      const row = rows.get(d) ?? 0;
      rows.set(d, row + 1);
      n.position = [d * 240, row * 160];
    }
  }
  wf.settings = { executionOrder: "v1", ...(wf.settings ?? {}) };
  return wf;
}

const SETTINGS = ["saveExecutionProgress", "saveManualExecutions", "saveDataErrorExecution", "saveDataSuccessExecution", "executionTimeout", "errorWorkflow", "timezone", "executionOrder", "callerPolicy", "callerIds", "timeSavedPerExecution", "availableInMCP"];

/** Only what n8n's API accepts when creating or replacing a workflow (it refuses read-only fields). */
export function writableWorkflow(wf: N8nWorkflow) {
  const settings = Object.fromEntries(Object.entries(wf.settings ?? {}).filter(([key]) => SETTINGS.includes(key)));
  return { name: wf.name, nodes: wf.nodes, connections: wf.connections ?? {}, settings };
}

// ---- Test runs ----

type Item = { json: Record<string, unknown> };

/**
 * The data a test run starts from, as if the trigger had just fired with it. A webhook's data
 * arrives under body (like a real call), so expressions like {{$json.body.email}} work in the test.
 */
export function triggerRunData(triggerName: string, sample: unknown, triggerType: string) {
  const list = (Array.isArray(sample) ? sample : [sample ?? {}]).map((s) => (s && typeof s === "object" ? (s as Record<string, unknown>) : { value: s }));
  const items: Item[] = list.map((json) => (/webhook$/i.test(triggerType) ? { json: { headers: {}, params: {}, query: {}, body: json } } : { json }));
  return { [triggerName]: [{ startTime: Date.now(), executionTime: 0, executionIndex: 0, source: [], executionStatus: "success", data: { main: [items] } }] };
}

/** For n8n versions without the run API: a copy whose trigger is a test webhook of the same name (so its connections still work). */
export function testCopy(wf: N8nWorkflow, path: string, catalog: Catalog | null): N8nWorkflow {
  const copy: N8nWorkflow = JSON.parse(JSON.stringify(writableWorkflow(wf)));
  copy.name = `[Baba test] ${wf.name}`.slice(0, 128);
  const trigger = triggerNodes(copy, catalog)[0];
  copy.nodes = copy.nodes.map((n) =>
    n === trigger || (trigger && n.name === trigger.name)
      ? { id: n.id ?? crypto.randomUUID(), name: n.name, type: "n8n-nodes-base.webhook", typeVersion: 2, position: n.position ?? [0, 0], webhookId: crypto.randomUUID(), parameters: { httpMethod: "POST", path, responseMode: "onReceived", options: {} } }
      : n,
  );
  return copy;
}

const outputItems = (run: RawNode) => {
  const main = (run.data as { main?: unknown[] } | undefined)?.main;
  return Array.isArray(main) ? main.flatMap((branch) => (Array.isArray(branch) ? (branch as Item[]) : [])) : [];
};
export const errorText = (e: unknown) => {
  if (!e || typeof e !== "object") return "";
  const err = e as { message?: unknown; description?: unknown };
  return [strOf(err.message), strOf(err.description)].filter(Boolean).join(" · ");
};

/** An execution step by step: what ran, how many items each step made (with a sample), and errors. */
export function summarizeExecution(execution: Record<string, unknown>, wf: N8nWorkflow | null) {
  const id = String(execution.id ?? "?");
  const status = strOf(execution.status);
  if (["new", "running", "waiting", "unknown"].includes(status) && !execution.stoppedAt) {
    return { ok: false, finished: false, text: `Test run ${id} is still running (${status}).` };
  }
  const result = (execution.data as { resultData?: { runData?: Record<string, RawNode[]>; error?: unknown; lastNodeExecuted?: string } } | undefined)?.resultData;
  if (!result?.runData) {
    return { ok: status === "success", finished: true, text: `Test run ${id}: ${status || "finished"}, but n8n didn't keep the details (the workflow's settings may not save execution data).` };
  }
  const lines: string[] = [];
  let failed = status !== "success";
  for (const [name, runs] of Object.entries(result.runData)) {
    const last = runs[runs.length - 1] ?? {};
    const error = errorText(last.error);
    if (error || last.executionStatus === "error") {
      failed = true;
      lines.push(`✗ ${name}: ${error || "failed"}`);
      continue;
    }
    const items = runs.flatMap(outputItems);
    const sample = items[0]?.json;
    let line = `✓ ${name}: ${items.length} ${items.length === 1 ? "item" : "items"}`;
    if (sample && Object.keys(sample).length) {
      const text = JSON.stringify(sample);
      line += ` · first: ${text.length > 300 ? `${text.slice(0, 300)}…` : text}`;
    }
    lines.push(line);
  }
  const ran = new Set(Object.keys(result.runData));
  const missed = (wf?.nodes ?? []).filter((n) => !n.disabled && n.type !== "n8n-nodes-base.stickyNote" && !ran.has(n.name)).map((n) => n.name);
  if (missed.length) {
    lines.push(`Didn't run: ${missed.join(", ")} (a step before them gave no items, an IF/Switch sent the data another way, or the run stopped early).`);
    failed = true;
  }
  const overall = errorText(result.error);
  if (overall && !lines.some((l) => l.includes(overall))) lines.push(`n8n said: ${overall}`);
  return { ok: !failed, finished: true, text: [`Test run ${id}: ${failed ? "failed" : "worked"}.`, ...lines].join("\n") };
}
