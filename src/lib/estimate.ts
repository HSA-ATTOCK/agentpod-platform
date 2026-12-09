/**
 * A guess at how long a task will take and what it will cost, before it starts, from the
 * workspace's own past tasks (similar requests), or typical figures when there's too little history.
 * Pure, so it can be tested and run in the browser as the person types.
 */

export type TaskKind = "website" | "app" | "research" | "document" | "data" | "outreach" | "quick";

/** One finished task, as sent to the browser (request shortened). */
export type PastTask = { request: string; cents: number; ms: number };

export type Estimate = {
  kind: TaskKind;
  /** Middle guess and a range (the middle half of similar tasks), in minutes and US cents. */
  minutes: number;
  cents: number;
  range: { minutes: [number, number]; cents: [number, number] };
  /** "similar": from `count` similar tasks in this workspace; "typical": Baba's usual figures. */
  basis: "similar" | "typical";
  count: number;
  /** Worth a "Go?" before starting. */
  big: boolean;
};

const KIND_RULES: [TaskKind, RegExp][] = [
  ["app", /\b(mobile app|ios app|android app|app store|play store|react native|expo)\b/i],
  ["website", /\b(website|web ?site|web page|webpage|landing page|home ?page|site|redesign|portfolio|online shop|e-?commerce|look like this)\b/i],
  ["data", /\b(spreadsheet|excel|xlsx|csv|chart|graph|dashboard|analy[sz]e|analysis|data|sales figures|forecast|budget|p&l|profit)\b/i],
  ["document", /\b(report|document|docx|pdf|proposal|presentation|slides|pptx|deck|policy|handbook|business plan|brochure|cv|resume|contract|letter|article|blog post|newsletter)\b/i],
  ["research", /\b(research|compare|competitors?|market|find (me )?(the )?(best|top|all)|look into|investigate|sources|suppliers|trends)\b/i],
  ["outreach", /\b(email|reply|replies|inbox|send|draft|linkedin|heyreach|campaign|message|calendar|meeting|invite|slack|hubspot)\b/i],
];

/** What kind of task a request looks like (the first rule that matches; short questions are quick). */
export function kindOf(text: string): TaskKind {
  for (const [kind, rule] of KIND_RULES) if (rule.test(text)) return kind;
  return "quick";
}

/** Baba's usual figures when the workspace has too few similar tasks: [low, high] minutes and cents. */
export const TYPICAL: Record<TaskKind, { minutes: [number, number]; cents: [number, number] }> = {
  quick: { minutes: [0.3, 1.5], cents: [2, 15] },
  outreach: { minutes: [1, 4], cents: [10, 60] },
  research: { minutes: [3, 8], cents: [40, 150] },
  document: { minutes: [4, 12], cents: [60, 250] },
  data: { minutes: [3, 10], cents: [40, 200] },
  website: { minutes: [15, 45], cents: [300, 1200] },
  app: { minutes: [30, 75], cents: [600, 2000] },
};

const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length > 3),
  );

/** How alike two requests are (shared words over all words), 0 to 1. */
export function likeness(a: string, b: string) {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

function quantile(sorted: number[], q: number) {
  if (sorted.length === 0) return 0;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** At least this many similar past tasks before they're used instead of the typical figures. */
export const MIN_SIMILAR = 3;

export function estimateTask(text: string, history: readonly PastTask[]): Estimate | null {
  const request = text.trim();
  if (request.length < 8) return null;
  const kind = kindOf(request);
  // The most alike past tasks of the same kind (up to 8)
  const similar = history
    .filter((t) => t.ms > 0 && t.cents >= 0 && kindOf(t.request) === kind)
    .map((t) => ({ t, score: likeness(request, t.request) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ t }) => t);

  let range: Estimate["range"];
  let mid: { minutes: number; cents: number };
  let basis: Estimate["basis"];
  if (similar.length >= MIN_SIMILAR) {
    const mins = similar.map((t) => t.ms / 60_000).sort((a, b) => a - b);
    const cents = similar.map((t) => t.cents).sort((a, b) => a - b);
    range = { minutes: [quantile(mins, 0.25), quantile(mins, 0.75)], cents: [quantile(cents, 0.25), quantile(cents, 0.75)] };
    mid = { minutes: quantile(mins, 0.5), cents: quantile(cents, 0.5) };
    basis = "similar";
  } else {
    range = { minutes: [...TYPICAL[kind].minutes], cents: [...TYPICAL[kind].cents] };
    mid = { minutes: (range.minutes[0] + range.minutes[1]) / 2, cents: (range.cents[0] + range.cents[1]) / 2 };
    basis = "typical";
  }
  return {
    kind,
    minutes: mid.minutes,
    cents: mid.cents,
    range,
    basis,
    count: basis === "similar" ? similar.length : 0,
    big: range.cents[1] >= 150 || range.minutes[1] >= 10,
  };
}

/** "about 40 seconds", "about 4 minutes", "about 1 hour 10 minutes". */
export function formatMinutes(minutes: number) {
  if (minutes < 1) return `about ${Math.max(10, Math.round((minutes * 60) / 10) * 10)} seconds`;
  if (minutes < 60) {
    const m = Math.max(1, Math.round(minutes));
    return `about ${m} minute${m === 1 ? "" : "s"}`;
  }
  const h = Math.floor(minutes / 60);
  const m = Math.round((minutes % 60) / 5) * 5;
  return `about ${h} hour${h === 1 ? "" : "s"}${m ? ` ${m} minutes` : ""}`;
}

/** "$0.80", "$12", "under $0.05". */
export function formatCents(cents: number) {
  if (cents < 5) return "under $0.05";
  if (cents >= 1000) return `$${Math.round(cents / 100)}`;
  return `$${(Math.round(cents / 5) * 5 / 100).toFixed(2)}`;
}

/** "About 4 minutes, about $0.80" (for the line under the box and the "Go?" question). */
export function estimateSentence(e: Estimate) {
  const cost = formatCents(e.cents);
  const time = formatMinutes(e.minutes);
  return `${time[0].toUpperCase()}${time.slice(1)}, ${cost.startsWith("under") ? cost : `about ${cost}`}`;
}

/** "from 6 similar tasks" or "a rough guess for a website". */
export function estimateBasis(e: Estimate) {
  if (e.basis === "similar") return `from ${e.count} similar tasks here`;
  const what: Record<TaskKind, string> = {
    quick: "a quick question",
    outreach: "an email or message task",
    research: "research",
    document: "a document",
    data: "data work",
    website: "a website",
    app: "a mobile app",
  };
  return `a rough guess for ${what[e.kind]}`;
}
