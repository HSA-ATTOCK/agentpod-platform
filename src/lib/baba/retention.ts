/**
 * Chat retention: an owner or admin can have chats deleted once they've had no activity for a while
 * (Settings → Workspace). No "server-only": the settings screen and unit tests use this file too.
 */

/** The choices in Settings (null keeps every chat). The database allows 30 to 3650 days. */
export const RETENTION_CHOICES: (number | null)[] = [null, 30, 90, 180, 365, 730];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Chats last active before this time are deleted; null when nothing should be. */
export function retentionCutoff(days: number | null | undefined, now = Date.now()) {
  if (days == null || !Number.isInteger(days) || days < 30 || days > 3650) return null;
  return new Date(now - days * DAY_MS).toISOString();
}

export function retentionLabel(days: number | null) {
  if (days == null) return "Keep all chats";
  if (days % 365 === 0) return days === 365 ? "1 year" : `${days / 365} years`;
  return `${days} days`;
}
