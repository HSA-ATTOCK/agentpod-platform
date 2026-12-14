import { fileDownloadUrl, fileKindFromName, formatBytes } from "./client";
import type { BabaStreamEvent } from "./protocol";
import type { ChatItem, TaskOutcome, TaskStep } from "@/types/chat";

/**
 * Builds the chat items for a run nobody is watching (scheduled workflows), the same way
 * the Ask Baba screen does live, so the conversation looks normal when opened later.
 */
export function createTranscript(conversationId: string, userItem: ChatItem) {
  const progressId = crypto.randomUUID();
  const items: ChatItem[] = [userItem];
  const startedAt = Date.now();
  let hadError = false;
  let changed = true;

  function progress() {
    let item = items.find((i) => i.id === progressId);
    if (!item) {
      item = { id: progressId, type: "progress", title: "Working on it", steps: [] };
      items.push(item);
    }
    return item as Extract<ChatItem, { type: "progress" }>;
  }

  return {
    items,
    /** True if items changed since the last call (so they need saving). */
    takeChanged() {
      const was = changed;
      changed = false;
      return was;
    },
    add(event: BabaStreamEvent) {
      switch (event.type) {
        case "step": {
          const p = progress();
          const step: TaskStep = { id: event.id, label: event.label, detail: event.detail, agent: event.agent, status: event.status };
          const at = p.steps.findIndex((s) => s.id === step.id);
          if (at >= 0) p.steps[at] = step;
          else p.steps.push(step);
          break;
        }
        case "message":
          if (!items.some((i) => i.id === event.id)) items.push({ id: event.id, type: "markdown", text: event.text });
          break;
        case "approval":
          if (!items.some((i) => i.type === "tool_approval" && i.toolUseId === event.toolUseId)) {
            items.push({
              id: crypto.randomUUID(),
              type: "tool_approval",
              toolUseId: event.toolUseId,
              toolName: event.toolName,
              summary: event.summary,
              status: "pending",
              ...(event.trust ? { trust: event.trust } : {}),
              ...(event.secondPerson ? { secondPerson: event.secondPerson } : {}),
            });
          }
          break;
        case "files": {
          const known = new Set(items.flatMap((i) => (i.type === "file" ? [i.file.id] : [])));
          for (const f of event.files) {
            if (known.has(f.id)) continue;
            items.push({
              id: `file-${f.id}`,
              type: "file",
              file: {
                id: f.id,
                name: f.name,
                kind: fileKindFromName(f.name),
                sizeLabel: formatBytes(f.sizeBytes),
                downloadUrl: fileDownloadUrl(f.id, conversationId),
              },
            });
          }
          break;
        }
        case "error":
          items.push({ id: crypto.randomUUID(), type: "error", text: event.message });
          hadError = true;
          break;
        case "connect_request":
          items.push({ id: `connect_request-${event.id}`, type: "connect_request", service: event.service, reason: event.reason, status: "pending", access: event.access });
          break;
        case "google_app_request":
          items.push({ id: `google_app_request-${event.id}`, type: "google_app_request", redirectUri: event.redirectUri, reason: event.reason, status: "pending", access: event.access });
          break;
        case "key_request":
          items.push({
            id: `key_request-${event.id}`,
            type: "key_request",
            serviceName: event.serviceName,
            apiHost: event.apiHost,
            headerName: event.headerName,
            headerPrefix: event.headerPrefix,
            queryParam: event.queryParam,
            instructions: event.instructions,
            status: "pending",
          });
          break;
        case "oauth_app_request":
          items.push({
            id: `oauth_app_request-${event.id}`,
            type: "oauth_app_request",
            service: event.service,
            serviceName: event.serviceName,
            redirectUri: event.redirectUri,
            consoleUrl: event.consoleUrl,
            steps: event.steps,
            reason: event.reason,
            status: "pending",
            ...(event.access ? { access: event.access } : {}),
          });
          break;
        case "db_request":
          items.push({ id: `db_request-${event.id}`, type: "db_request", engine: event.engine, reason: event.reason, status: "pending" });
          break;
        case "hostinger_request":
          if (!items.some((i) => i.id === `hostinger_request-${event.id}`)) {
            items.push({ id: `hostinger_request-${event.id}`, type: "hostinger_request", reason: event.reason, status: "pending" });
          }
          break;
        case "github_request":
          if (!items.some((i) => i.id === `github_request-${event.id}`)) {
            items.push({ id: `github_request-${event.id}`, type: "github_request", reason: event.reason, status: "pending" });
          }
          break;
        case "whatsapp_request":
          if (!items.some((i) => i.id === `whatsapp_request-${event.id}`)) {
            items.push({ id: `whatsapp_request-${event.id}`, type: "whatsapp_request", reason: event.reason, status: "pending" });
          }
          break;
        case "cloudflare_request":
          if (!items.some((i) => i.id === `cloudflare_request-${event.id}`)) {
            items.push({ id: `cloudflare_request-${event.id}`, type: "cloudflare_request", reason: event.reason, status: "pending" });
          }
          break;
        case "n8n_request":
          if (!items.some((i) => i.id === `n8n_request-${event.id}`)) {
            items.push({ id: `n8n_request-${event.id}`, type: "n8n_request", reason: event.reason, status: "pending", ...(event.credential ? { credential: event.credential } : {}) });
          }
          break;
        case "choices":
          if (!items.some((i) => i.id === `choices-${event.id}`)) {
            items.push({ id: `choices-${event.id}`, type: "choices", question: event.question, options: event.options });
          }
          break;
        case "heyreach_request":
          if (!items.some((i) => i.id === `heyreach_request-${event.id}`)) {
            items.push({ id: `heyreach_request-${event.id}`, type: "heyreach_request", reason: event.reason, status: "pending", ...(event.org ? { org: true } : {}), ...(event.linkedin ? { linkedin: event.linkedin } : {}) });
          }
          break;
        case "vercel_request":
          if (!items.some((i) => i.id === `vercel_request-${event.id}`)) {
            items.push({ id: `vercel_request-${event.id}`, type: "vercel_request", mode: event.mode, reason: event.reason, project: event.project, variables: event.variables, status: "pending" });
          }
          break;
        case "done": {
          const p = items.find((i) => i.id === progressId) as Extract<ChatItem, { type: "progress" }> | undefined;
          if (event.reason === "budget_reached") {
            if (p) {
              p.title = "Paused at spending cap";
              p.steps = p.steps.map((s) => (s.status === "running" ? { ...s, status: "pending" } : s));
            }
            items.push({ id: crypto.randomUUID(), type: "budget_paused", status: "paused" });
          } else if (p) {
            p.title = "Done";
            p.steps = p.steps.map((s) => (s.status === "failed" ? s : { ...s, status: "done" }));
          }
          // The "Completed in …" line under the task
          // (not while it waits for someone's OK: it carries on once approved)
          if (event.reason !== "needs_approval" && !items.some((i) => i.type === "task_time")) {
            const outcome = taskOutcome(event.reason, hadError);
            items.push({ id: `task-time-${userItem.id}-${outcome}`, type: "task_time", startedAt, finishedAt: Math.max(startedAt, event.at ?? Date.now()), outcome });
          }
          break;
        }
        default:
          return;
      }
      changed = true;
    },
  };
}

/** How a task ended, for the "Completed in …" line, from the stream's "done" reason. */
export function taskOutcome(reason: Extract<BabaStreamEvent, { type: "done" }>["reason"], hadError: boolean): TaskOutcome {
  if (reason === "budget_reached") return "paused";
  if (reason === "failed" || reason === "terminated" || reason === "refusal" || hadError) return "failed";
  return "done";
}
