/**
 * Undo for approved actions (pure): after a step a person approved has run, what would put things
 * back, as another tool call. Only for steps that can really be reversed: a sent email or message,
 * a deploy or a booking change can't, so they get none. The server side is undo.ts.
 */

type Input = Record<string, unknown>;

/** How long an undo stays offered. */
export const UNDO_DAYS = 7;

/** What was there before the step ran (read by undo.ts just before and after it). */
export type UndoFacts = {
  /** The website version on the preview link before a restore */
  previousVersion?: number | null;
  /** The version on the live website before a publish (null = it wasn't live) */
  previousProductionVersion?: number | null;
  /** The memory entry before it was deleted */
  memory?: { category: string; content: string } | null;
  /** The copy n8n_save / n8n_delete / a restore kept just before changing the workflow */
  n8nVersionId?: string | null;
};

export type UndoPlan = { tool: string; input: Input; label: string };

const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const UUID = /\(id ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/i;
const SNAPSHOT = /restore (?:Hostinger DNS )?snapshot (\d+) \(hostinger_restore_dns\)/;
const PREVIOUS_COMMIT = /\(previous commit ([0-9a-f]{40}) on branch ([^)\s]+)\)/;

/** Where a path step puts the site: "6wix.com/bb". */
function pathText(input: Input) {
  const domain = str(input, "domain");
  const path = str(input, "path");
  return path && !domain.includes("/") ? `${domain}${path.startsWith("/") ? "" : "/"}${path}` : domain;
}

/** A closed issue or pull request is reopened, and the other way round. */
function githubToggle(name: string, input: Input, result: string): UndoPlan | null {
  const action = str(input, "action");
  const repo = str(input, "repo");
  const number = Number(input.number);
  if ((action !== "close" && action !== "reopen") || !repo || !Number.isInteger(number) || !/^(Closed|Reopened)\b/.test(result)) return null;
  const back = action === "close" ? "reopen" : "close";
  const what = name === "github_issue" ? "issue" : "pull request";
  return { tool: name, input: { repo, action: back, number }, label: `${back === "reopen" ? "Reopen" : "Close"} ${what} #${number} on ${repo}` };
}

/** The tool call that undoes `name` (run with `input`, which answered `result`), or null when it can't be undone. */
export function undoPlan(name: string, input: Input, result: string, facts: UndoFacts): UndoPlan | null {
  const siteId = str(input, "site_id");
  const workflowId = str(input, "workflow_id");
  switch (name) {
    case "site_restore_version": {
      const prev = facts.previousVersion;
      if (!siteId || typeof prev !== "number" || prev === Number(input.version)) return null;
      return { tool: "site_restore_version", input: { site_id: siteId, version: prev }, label: `Put version ${prev} back on the preview link` };
    }
    case "site_publish_production": {
      const prev = facts.previousProductionVersion;
      if (!siteId || typeof prev !== "number" || (input.version !== undefined && prev === Number(input.version))) return null;
      return { tool: "site_publish_production", input: { site_id: siteId, version: prev }, label: `Put version ${prev} back on the live website` };
    }
    case "site_schedule_update": {
      const id = UUID.exec(result)?.[1];
      return id ? { tool: "site_scheduled_updates", input: { cancel_id: id }, label: "Cancel the scheduled change" } : null;
    }
    case "memory_delete":
      return facts.memory ? { tool: "memory_save", input: { category: facts.memory.category, content: facts.memory.content }, label: "Put the deleted memory back" } : null;
    case "n8n_save": {
      if (workflowId) return facts.n8nVersionId ? { tool: "n8n_versions", input: { workflow_id: workflowId, action: "restore", version_id: facts.n8nVersionId }, label: "Put the workflow back as it was before" } : null;
      const made = /\(workflow_id ([^)\s]+)\)/.exec(result)?.[1];
      return made ? { tool: "n8n_delete", input: { workflow_id: made }, label: "Delete the workflow it created (a copy is kept)" } : null;
    }
    case "n8n_publish":
      if (!workflowId) return null;
      return input.on === false
        ? { tool: "n8n_publish", input: { workflow_id: workflowId, on: true }, label: "Switch the workflow back on" }
        : { tool: "n8n_publish", input: { workflow_id: workflowId, on: false }, label: "Switch the workflow off again" };
    case "n8n_delete":
      return workflowId && facts.n8nVersionId ? { tool: "n8n_versions", input: { workflow_id: workflowId, action: "restore", version_id: facts.n8nVersionId }, label: "Bring the workflow back (as a new workflow, switched off)" } : null;
    case "n8n_versions":
      return input.action === "restore" && workflowId && facts.n8nVersionId ? { tool: "n8n_versions", input: { workflow_id: workflowId, action: "restore", version_id: facts.n8nVersionId }, label: "Undo the restore" } : null;
    case "github_push":
    case "github_restore_commit":
    case "github_pull_request": {
      const repo = str(input, "repo");
      if (name === "github_pull_request" && str(input, "action") !== "merge") return githubToggle(name, input, result);
      const prev = PREVIOUS_COMMIT.exec(result);
      if (!prev || !repo) return null;
      return { tool: "github_restore_commit", input: { repo, branch: prev[2], commit_sha: prev[1] }, label: `Put the files on ${repo} (${prev[2]}) back as they were` };
    }
    case "github_issue":
      return githubToggle(name, input, result);
    case "hostinger_dns_update":
    case "hostinger_point_to_vercel": {
      const snapshot = SNAPSHOT.exec(result)?.[1];
      const domain = str(input, "domain");
      if (!snapshot || !domain) return null;
      return {
        tool: "hostinger_restore_dns",
        input: { domain, snapshot_id: Number(snapshot) },
        label: `Put ${domain}'s DNS records back as they were${name === "hostinger_point_to_vercel" ? " (the domain stays added on Vercel)" : ""}`,
      };
    }
    case "cloudflare_add_path":
    case "vercel_add_path": {
      // Something else was replaced or switched on to make room: taking the path off wouldn't bring that back
      if (input.replace_existing === true || input.proxy_existing === true || !str(input, "domain")) return null;
      const { replace_existing: _r, proxy_existing: _p, ...same } = input;
      void _r;
      void _p;
      return { tool: name.replace("_add_", "_remove_"), input: same, label: `Stop showing the site at ${pathText(input)}` };
    }
    case "cloudflare_remove_path":
    case "vercel_remove_path":
      return str(input, "domain") ? { tool: name.replace("_remove_", "_add_"), input: { ...input }, label: `Show the site at ${pathText(input)} again` } : null;
    default:
      return null;
  }
}

export type UndoRow = { id: string; label: string; toolName: string; createdAt: string; status: "available" | "running" | "done" | "failed"; error: string | null };

const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })} ${d.toISOString().slice(11, 16)} UTC`;
};

/** For Baba (approved_action_undo with action list). */
export function undoListText(rows: UndoRow[]) {
  const open = rows.filter((r) => r.status === "available");
  const undone = rows.filter((r) => r.status === "done");
  const failed = rows.filter((r) => r.status === "failed");
  if (!open.length && !undone.length && !failed.length) return `Nothing approved in the last ${UNDO_DAYS} days can be undone.`;
  const line = (r: UndoRow) => `- ${r.id}: ${r.label} (after ${r.toolName}, ${when(r.createdAt)})${r.error ? `: ${r.error}` : ""}`;
  return [
    open.length ? "Approved actions that can be undone (newest first; undo_id, what undo does, when it was done):" : "Nothing left to undo.",
    ...open.map(line),
    ...(undone.length ? ["Already undone:", ...undone.map(line)] : []),
    ...(failed.length ? ["Undo didn't work:", ...failed.map(line)] : []),
  ].join("\n");
}
