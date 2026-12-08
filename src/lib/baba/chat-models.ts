/**
 * The models and effort levels a person can pick for a new chat in Ask Baba (the picker under
 * the message box). The pick is applied to Baba itself when the chat's Claude session starts, and
 * stays for that chat: Claude can't change a running chat's model. Specialists keep the models set
 * in Admin → Agents. Used on both the browser and the server.
 */

export const CHAT_MODELS = [
  { id: "claude-opus-5-5", label: "Opus 5.5", description: "Most capable, for hard tasks. Costs the most." },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", description: "Strong and balanced. Good for most work." },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", description: "Fastest and cheapest, for quick and simple tasks." },
] as const;

export const CHAT_EFFORTS = [
  { id: "low", label: "Low", description: "Quickest answers, lowest cost." },
  { id: "medium", label: "Medium", description: "A good balance for most tasks." },
  { id: "high", label: "High", description: "Thinks hardest. Slower and costs more." },
] as const;

export type ChatModelId = (typeof CHAT_MODELS)[number]["id"];
export type ChatEffort = (typeof CHAT_EFFORTS)[number]["id"];
/** A specific model and effort for a chat. No choice (null) means Baba's usual setting. */
export type ChatModelChoice = { model: ChatModelId; effort: ChatEffort };

/** A choice sent by the browser, checked: null for anything that isn't a model and effort from the lists. */
export function parseChatModel(value: unknown): ChatModelChoice | null {
  if (!value || typeof value !== "object") return null;
  const { model, effort } = value as { model?: unknown; effort?: unknown };
  const m = CHAT_MODELS.find((x) => x.id === model);
  const e = CHAT_EFFORTS.find((x) => x.id === effort);
  return m && e ? { model: m.id, effort: e.id } : null;
}

/** Same model and effort (null: Baba's usual setting). */
export function sameChoice(a: ChatModelChoice | null | undefined, b: ChatModelChoice | null | undefined) {
  return a === b || (a != null && b != null && a.model === b.model && a.effort === b.effort);
}

/** "Sonnet 5.5 · Medium" */
export function chatModelLabel(choice: ChatModelChoice) {
  const m = CHAT_MODELS.find((x) => x.id === choice.model)?.label ?? choice.model;
  const e = CHAT_EFFORTS.find((x) => x.id === choice.effort)?.label ?? choice.effort;
  return `${m} · ${e}`;
}
