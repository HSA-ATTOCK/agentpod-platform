/**
 * The models and effort levels a person can pick for a new chat in Ask Baba (the picker under
 * the message box). The pick is applied to Baba and every specialist when the chat's Claude session
 * starts (a model picked for one agent in the chat wins, see agent-models-core), and stays for that
 * chat; with no pick, each agent uses its model from Admin → Agents. Used on both the browser and the server.
 */

/**
 * Rough price, for the picker. List prices per million tokens (input / output), from Anthropic's
 * pricing: Opus 5.5 $4 / $20, Sonnet 5.5 $2 / $10, Haiku 5.5 $0.10 / $0.50 while the chat is under
 * 100K tokens and $0.50 / $2.50 above (long chats and tasks with big files are usually above). So
 * Opus costs about 2× Sonnet, and Sonnet about 4× (long chats) to 20× (short ones) Haiku.
 */
export const CHAT_MODELS = [
  {
    id: "claude-opus-5-5",
    label: "Opus 5.5",
    description: "Most capable, for hard tasks. Costs the most.",
    price: { level: 4, relative: "≈ 2× Sonnet", perMillion: "$4 in / $20 out" },
  },
  {
    id: "claude-sonnet-5-5",
    label: "Sonnet 5.5",
    description: "Strong and balanced. Good for most work.",
    price: { level: 3, relative: "≈ 4–20× Haiku", perMillion: "$2 in / $10 out" },
  },
  {
    id: "claude-haiku-5-5",
    label: "Haiku 5.5",
    description: "Fastest and cheapest, for quick and simple tasks.",
    price: { level: 1, relative: "Cheapest", perMillion: "$0.10–0.50 in / $0.50–2.50 out" },
  },
] as const;

export const CHAT_EFFORTS = [
  { id: "low", label: "Low", description: "Quickest answers, lowest cost." },
  { id: "medium", label: "Medium", description: "A good balance for most tasks." },
  { id: "high", label: "High", description: "Thinks hardest. Slower, and can cost noticeably more." },
] as const;

export type ChatModelId = (typeof CHAT_MODELS)[number]["id"];
export type ChatEffort = (typeof CHAT_EFFORTS)[number]["id"];
/** A specific model and effort for a chat. No choice (null) means Baba's usual setting. */
export type ChatModelChoice = { model: ChatModelId; effort: ChatEffort };

/** Models picked in Ask Baba, as kept on the server (see lib/baba/model-picks). */
export type ModelPicks = {
  /** False until supabase/migrations/20261210090000_chat_model_picks.sql is run: the browser keeps picks itself. */
  available: boolean;
  /** The pick for new chats: undefined when none was made. */
  newChats?: ChatModelChoice | null;
  /** Picks waiting for a started chat's next message, by chat. */
  chats: Record<string, ChatModelChoice | null>;
};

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

/**
 * The model a chat runs on: the one on its last message that set one (the message that started it,
 * or that switched it to another model). null: Baba's usual setting.
 */
export function chatModelOf(items: readonly { type: string; model?: ChatModelChoice | null }[]): ChatModelChoice | null {
  return items.findLast((i) => i.type === "user" && i.model !== undefined)?.model ?? null;
}

/** "Sonnet 5.5 · Medium" */
export function chatModelLabel(choice: ChatModelChoice) {
  const m = CHAT_MODELS.find((x) => x.id === choice.model)?.label ?? choice.model;
  const e = CHAT_EFFORTS.find((x) => x.id === choice.effort)?.label ?? choice.effort;
  return `${m} · ${e}`;
}
