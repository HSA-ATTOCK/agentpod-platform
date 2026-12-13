/**
 * The warning under the message box when a request is likely to cost more than the chat has left
 * before it pauses at its spending cap (from the time and cost estimate, lib/estimate.ts).
 */

const dollars = (cents: number) => `$${(Math.max(0, cents) / 100).toFixed(2)}`;

export type CapWarning = { level: "likely" | "maybe"; text: string };

/** Below this the guess is too small to be worth a warning. */
const MIN_CENTS = 5;

/** `cheaper`: the name of a cheaper model to suggest (the chat isn't on it), if any. */
export function capWarning(estimate: { cents: number; range: { cents: [number, number] } }, leftCents: number | null, cheaper?: string): CapWarning | null {
  const warning = baseWarning(estimate, leftCents);
  if (!warning || !cheaper) return warning;
  return { ...warning, text: `${warning.text} Picking ${cheaper} in the model picker costs much less.` };
}

function baseWarning(estimate: { cents: number; range: { cents: [number, number] } }, leftCents: number | null): CapWarning | null {
  if (leftCents === null || estimate.range.cents[1] < MIN_CENTS) return null;
  if (leftCents <= 0) {
    return { level: "likely", text: "This chat is already at its spending cap, so Baba will pause straight away and ask you to Continue." };
  }
  if (estimate.cents > leftCents) {
    return {
      level: "likely",
      text: `Tasks like this usually cost about ${dollars(estimate.cents)}, but this chat has ${dollars(leftCents)} left before its spending cap. It will probably pause and ask you to Continue.`,
    };
  }
  if (estimate.range.cents[1] > leftCents) {
    return { level: "maybe", text: `This chat has ${dollars(leftCents)} left before its spending cap; a bigger version of this task might pause there.` };
  }
  return null;
}

/** What the chat can still spend: its own cap (or a new chat's cap) minus what it has cost. null when not known. */
export function capLeftCents(chat: { cost?: { cents: number; capCents: number | null } } | null, newChatCapCents: number | undefined) {
  const cap = chat?.cost?.capCents ?? newChatCapCents;
  if (cap === undefined || cap === null) return null;
  return Math.max(0, cap - (chat?.cost?.cents ?? 0));
}
