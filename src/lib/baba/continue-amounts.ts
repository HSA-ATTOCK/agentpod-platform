/**
 * How much "Continue" can add to a chat paused at its spending cap.
 * No "server-only": the chat screen shows the same choices the server accepts.
 */

/** The fixed amounts offered besides the chat's own cap, in cents. */
const EXTRA_CHOICES = [500, 1000];

export type ContinueLimits = {
  /** The workspace's cap per chat (Settings → AI & spending), in cents. */
  perChatCents: number;
  /** A per-task limit set by the platform owner (plan or override), if any. */
  planCapCents?: number | null;
  /** What's left of the workspace's monthly limit, if it has one. */
  monthLeftCents?: number | null;
};

/**
 * The amounts one Continue may add, smallest first: the chat's own cap, $5 and $10, each within
 * the platform owner's per-task limit and what's left this month. The smallest is always offered.
 */
export function continueChoices({ perChatCents, planCapCents, monthLeftCents }: ContinueLimits) {
  const base = Math.max(1, Math.round(perChatCents));
  const all = [...new Set([base, ...EXTRA_CHOICES])].sort((a, b) => a - b);
  const smallest = all[0];
  return all.filter(
    (cents) =>
      cents === smallest ||
      ((planCapCents == null || cents <= planCapCents) && (monthLeftCents == null || cents <= monthLeftCents)),
  );
}

/** The amount to add: the one asked for if it's offered, otherwise the smallest. */
export function pickContinueCents(requested: unknown, choices: number[]) {
  return typeof requested === "number" && choices.includes(requested) ? requested : choices[0];
}
