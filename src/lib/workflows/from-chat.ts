/**
 * "Make it a workflow" under Baba's reply: opens Workflows with a new workflow filled in from the chat
 * (the same request, every Monday at 09:00, a cap from what the chat cost), to check and save.
 * Used on the browser; no "server-only".
 */
import { suggestTemplateTitle } from "@/lib/templates";

const AUTO_TAG = "[Sent automatically by Baba's server]";
const INSTRUCTION_MAX = 4000;
const NAME_MAX = 100;
const CAP_MIN = 1;
const CAP_MAX = 50;

/** What the chat cost, rounded up to whole dollars ($1 to $50): a run like it should fit. */
const capFor = (cents: number) => Math.min(CAP_MAX, Math.max(CAP_MIN, Math.ceil(Math.max(0, cents) / 100)));

export function workflowLinkFromChat(base: string, request: string, chatCostCents: number) {
  const instruction = request.replace(AUTO_TAG, "").trim().slice(0, INSTRUCTION_MAX);
  const query = new URLSearchParams({ from: "chat", name: suggestTemplateTitle(instruction), instruction, cap: capFor(chatCostCents).toFixed(2) });
  return `${base}?${query.toString()}`;
}

export type WorkflowPrefill = { name: string; instruction: string; frequency: "weekly"; day: number; time: string; cap: string };

export function workflowPrefill(params: URLSearchParams | { get(name: string): string | null }): WorkflowPrefill | null {
  if (params.get("from") !== "chat") return null;
  const instruction = (params.get("instruction") ?? "").replace(AUTO_TAG, "").trim().slice(0, INSTRUCTION_MAX);
  if (!instruction) return null;
  const name = (params.get("name") ?? "").trim().slice(0, NAME_MAX) || suggestTemplateTitle(instruction);
  const cap = Number(params.get("cap"));
  return {
    name,
    instruction,
    frequency: "weekly",
    day: 1,
    time: "09:00",
    cap: (Number.isFinite(cap) ? Math.min(CAP_MAX, Math.max(CAP_MIN, cap)) : CAP_MIN).toFixed(2),
  };
}
