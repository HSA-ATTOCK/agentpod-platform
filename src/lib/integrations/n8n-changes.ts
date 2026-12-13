import { triggerNodes, type Catalog, type N8nNode, type N8nWorkflow } from "./n8n-workflow";

/**
 * Reading a workflow for people: what a change does (before → after, for the approval card) and
 * what a workflow does (its steps as a tree from the trigger). Pure, for tests.
 */

const MAX_LINES = 25;
const STICKY = "n8n-nodes-base.stickyNote";

/** JSON with object keys sorted, so the same value always compares equal. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const show = (value: unknown) => {
  if (value === undefined) return "(none)";
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
};
const short = (type: string) => type.split(".").pop() ?? type;

/** Keys of b then the ones only in a, without repeats. */
const keysOf = (a: Record<string, unknown> = {}, b: Record<string, unknown> = {}) => [...new Set([...Object.keys(b), ...Object.keys(a)])];

function valueChanges(prefix: string, a: Record<string, unknown> = {}, b: Record<string, unknown> = {}) {
  return keysOf(a, b)
    .filter((k) => stable(a[k]) !== stable(b[k]))
    .map((k) => `${prefix}${k}: ${show(a[k])} → ${show(b[k])}`);
}

function linkSet(wf: N8nWorkflow, rename: (name: string) => string = (x) => x) {
  const set = new Map<string, string>();
  for (const [from, kinds] of Object.entries(wf.connections ?? {})) {
    for (const outputs of Object.values(kinds ?? {})) {
      (outputs ?? []).forEach((list, output) => {
        for (const link of list ?? []) {
          if (!link || typeof link.node !== "string") continue;
          const a = rename(from);
          const b = rename(link.node);
          set.set(`${a}\u0000${b}\u0000${output}`, `"${a}" → "${b}"${output > 0 ? ` (output ${output + 1})` : ""}`);
        }
      });
    }
  }
  return set;
}

/** What saving `after` over `before` changes, one plain line each (at most 25, then a count). */
export function workflowChanges(before: N8nWorkflow, after: N8nWorkflow): string[] {
  const lines: string[] = [];
  if (before.name !== after.name) lines.push(`Name: ${show(before.name)} → ${show(after.name)}`);

  // Match steps by id (so a rename is a rename), else by name
  const beforeNodes = before.nodes ?? [];
  const afterNodes = after.nodes ?? [];
  const matched = new Map<N8nNode, N8nNode>();
  const used = new Set<N8nNode>();
  for (const b of afterNodes) {
    const a = (b.id && beforeNodes.find((x) => x.id === b.id && !used.has(x))) || beforeNodes.find((x) => x.name === b.name && !used.has(x) && !(x.id && b.id && x.id !== b.id && afterNodes.some((y) => y.id === x.id)));
    if (a) {
      matched.set(b, a);
      used.add(a);
    }
  }
  const renamedTo = new Map<string, string>();
  for (const [b, a] of matched) if (a.name !== b.name) renamedTo.set(a.name, b.name);

  for (const [from, to] of renamedTo) lines.push(`Renamed step "${from}" → "${to}"`);
  for (const b of afterNodes) if (!matched.has(b) && b.type !== STICKY) lines.push(`Added step "${b.name}" (${short(b.type)})`);
  for (const a of beforeNodes) if (!used.has(a) && a.type !== STICKY) lines.push(`Removed step "${a.name}" (${short(a.type)})`);

  for (const b of afterNodes) {
    const a = matched.get(b);
    if (!a) continue;
    const step = `"${b.name}": `;
    if (a.type !== b.type) lines.push(`${step}type ${short(a.type)} → ${short(b.type)}`);
    lines.push(...valueChanges(step, a.parameters, b.parameters));
    if (a.typeVersion !== b.typeVersion) lines.push(`${step}version ${a.typeVersion} → ${b.typeVersion}`);
    for (const kind of keysOf(a.credentials, b.credentials)) {
      const x = a.credentials?.[kind];
      const y = b.credentials?.[kind];
      if ((x?.id ?? "") !== (y?.id ?? "")) lines.push(`${step}login ${kind}: ${x?.name ?? x?.id ?? "(none)"} → ${y?.name ?? y?.id ?? "(none)"}`);
    }
    if (Boolean(a.disabled) !== Boolean(b.disabled)) lines.push(`${step}switched ${b.disabled ? "off" : "on"}`);
  }

  const oldLinks = linkSet(before, (name) => renamedTo.get(name) ?? name);
  const newLinks = linkSet(after);
  for (const [key, text] of newLinks) if (!oldLinks.has(key)) lines.push(`New link: ${text}`);
  for (const [key, text] of oldLinks) if (!newLinks.has(key)) lines.push(`Removed link: ${text}`);

  lines.push(...valueChanges("Settings: ", before.settings, after.settings));
  return lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), `…and ${lines.length - MAX_LINES} more changes`] : lines;
}

// ---- Explaining a workflow ----

function label(node: N8nNode, catalog: Catalog | null) {
  return `${node.name} (${catalog?.get(node.type)?.displayName ?? short(node.type)})`;
}

function startsWith(node: N8nNode, catalog: Catalog | null) {
  const name = catalog?.get(node.type)?.displayName ?? short(node.type);
  const path = typeof node.parameters?.path === "string" ? node.parameters.path : "";
  const how = /webhook$/i.test(node.type) && path ? `: ${typeof node.parameters.httpMethod === "string" ? node.parameters.httpMethod : "GET"} /webhook/${path}` : "";
  return `${node.name} (${name}${how})`;
}

/** The labels of a step's outputs: true/false for If, numbered for Switch and other many-output steps. */
function outputLabel(node: N8nNode, output: number, outputs: number) {
  if (/\.if$/i.test(node.type)) return output === 0 ? "[true] " : output === 1 ? "[false] " : `[output ${output + 1}] `;
  if (outputs > 1) return `[output ${output + 1}] `;
  return "";
}

/** A plain description: how it starts, its steps as a tree, steps that never run, and the logins it uses. */
export function explainWorkflow(wf: N8nWorkflow, catalog: Catalog | null): string {
  const nodes = (wf.nodes ?? []).filter((n) => n.type !== STICKY);
  const byName = new Map(nodes.map((n) => [n.name, n]));
  const lines = [`Workflow "${wf.name}": ${nodes.length} step${nodes.length === 1 ? "" : "s"}.`];
  const triggers = triggerNodes({ ...wf, nodes }, catalog);
  const incoming = new Set(Object.values(wf.connections ?? {}).flatMap((kinds) => Object.values(kinds ?? {}).flatMap((outs) => (outs ?? []).flatMap((list) => (list ?? []).map((l) => l?.node)))));
  const roots = triggers.length ? triggers : nodes.filter((n) => !incoming.has(n.name));
  lines.push(triggers.length ? `Starts with: ${triggers.map((t) => startsWith(t, catalog)).join("; ")}` : "Starts with: no trigger, so it can't run by itself (only by hand or from another workflow).");

  const seen = new Set<string>();
  const tree: string[] = [];
  const walk = (node: N8nNode, prefix: string, own: string, childPrefix: string) => {
    if (seen.has(node.name)) {
      tree.push(`${prefix}${own}${node.name} (see above)`);
      return;
    }
    seen.add(node.name);
    tree.push(`${prefix}${own}${label(node, catalog)}`);
    const outputs = wf.connections?.[node.name]?.main ?? [];
    const children = outputs.flatMap((list, output) => (list ?? []).filter((l) => l && byName.has(l.node)).map((l) => ({ node: byName.get(l.node)!, tag: outputLabel(node, output, outputs.length) })));
    children.forEach((child, i) => {
      const last = i === children.length - 1;
      walk(child.node, childPrefix, `${last ? "└─ " : "├─ "}${child.tag}`, `${childPrefix}${last ? "   " : "│  "}`);
    });
  };
  for (const root of roots) walk(root, "", "", "");
  lines.push("", ...tree, "");

  const never = nodes.filter((n) => !seen.has(n.name));
  if (never.length) lines.push(`Not linked to anything (never runs): ${never.map((n) => n.name).join(", ")}`);
  const logins = new Map<string, string>();
  for (const n of nodes) for (const [kind, cred] of Object.entries(n.credentials ?? {})) logins.set(`${kind}:${cred?.id ?? cred?.name}`, `${cred?.name ?? cred?.id ?? "?"} (${kind})`);
  lines.push(`Logins used: ${[...logins.values()].join(", ") || "none"}`);
  return lines.join("\n");
}
