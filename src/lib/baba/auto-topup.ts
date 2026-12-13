/**
 * Automatic top-up: when a chat reaches its spending cap, Baba's server may raise the cap by itself,
 * up to an allowance per chat per month that an owner or admin sets in Settings → AI & spending.
 * No "server-only": unit tests use this file directly.
 */

export type TopupState = {
  /** The allowance per chat per month (0: off). */
  allowanceCents: number;
  /** What was already added automatically to this chat this month. */
  usedCents: number;
  /** One top-up: the chat's own cap (Settings → AI & spending). */
  stepCents: number;
  /** What's left of the workspace's monthly limit, if it has one. */
  monthLeftCents: number | null;
};

/** How much to add now, in cents (0: don't, ask the person). */
export function autoTopupCents({ allowanceCents, usedCents, stepCents, monthLeftCents }: TopupState) {
  const left = Math.round(allowanceCents) - Math.round(usedCents);
  const add = Math.min(Math.max(1, Math.round(stepCents)), left, monthLeftCents ?? Infinity);
  return Math.max(0, Math.floor(add));
}
