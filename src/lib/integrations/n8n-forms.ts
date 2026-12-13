import type { N8nWorkflow } from "./n8n-workflow";

/**
 * Website forms → n8n (pure: no server code, unit tests use it).
 * A website Baba built can send each form message on to a workflow in the workspace's n8n. The workflow
 * must start with a switched-on Webhook step that takes POST with no login, at a fixed path; the form
 * message arrives as JSON (formPayload) in the webhook's body.
 */

const WEBHOOK = /\.webhook$/;

/** The webhook path a workflow takes form messages at, or what stops it. */
export function formHookFrom(wf: N8nWorkflow): { path: string; node: string } | { problem: string } {
  const hooks = wf.nodes.filter((n) => WEBHOOK.test(n.type) && !n.disabled);
  if (!hooks.length) return { problem: `Workflow "${wf.name}" doesn't start with a Webhook step: add one (HTTP Method POST) so the website can send it form messages.` };
  const method = (n: (typeof hooks)[number]) => String(n.parameters?.httpMethod ?? "GET").toUpperCase();
  const node = hooks.find((n) => method(n) === "POST");
  if (!node) return { problem: `The Webhook step "${hooks[0].name}" takes GET; set its HTTP Method to POST so it can receive form messages.` };
  const path = String(node.parameters?.path ?? "").replace(/^\/+/, "").trim();
  if (!path) return { problem: `The Webhook step "${node.name}" has no path; give it one (for example "website-form").` };
  if (path.includes(":")) return { problem: `The Webhook step "${node.name}" has a path with a variable part (${path}); give it a fixed path.` };
  const auth = node.parameters?.authentication;
  if (auth && auth !== "none") return { problem: `The Webhook step "${node.name}" asks for a login; set its Authentication to None (the website sends no login).` };
  if (!wf.active) return { problem: `Workflow "${wf.name}" is switched off, so n8n won't answer at its live address. Test it, then switch it on first.` };
  return { path, node: node.name };
}

export type FormMessage = {
  form: string;
  site: { id: string; name: string };
  reference: string;
  page: string | null;
  submitted_at: string;
  fields: Record<string, unknown>;
};

/** What n8n receives for one form message: only the visitor's own fields (Baba's markers left out). */
export function formPayload(input: { siteId: string; siteName: string; formName: string; reference: string; page: string | null; data: Record<string, unknown>; at: Date }): FormMessage {
  return {
    form: input.formName,
    site: { id: input.siteId, name: input.siteName },
    reference: input.reference,
    page: input.page,
    submitted_at: input.at.toISOString(),
    fields: Object.fromEntries(Object.entries(input.data).filter(([key]) => !key.startsWith("_"))),
  };
}
