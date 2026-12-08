/**
 * Which of a conversation's files can be downloaded. Claude only lets files that the agents made
 * (saved in /mnt/session/outputs/) be downloaded again: files uploaded into the conversation (a
 * screenshot you attached, or a specialist's file handed over to Baba) are readable by the agents
 * but can't be downloaded. Files also expire 30 days after they were made.
 * No "server-only" import: unit tests use this file directly.
 */

export type FileInfo = { downloadable?: boolean; expires_at?: string | null };

/** Why a file can't be downloaded, or null when it can. */
export function fileUnavailableReason(file: FileInfo | undefined, now = Date.now()): string | null {
  if (!file) return "This file is no longer part of this chat.";
  if (file.downloadable === false) {
    return "This is a file that was uploaded to Baba (for example a screenshot you attached), not one Baba made, so it can't be downloaded back from here. Your own copy is unchanged. If you need it from Baba, ask Baba to save a copy for download.";
  }
  if (file.expires_at && Date.parse(file.expires_at) <= now) {
    return "This file has expired: Baba keeps the files it makes for 30 days. Ask Baba to make it again.";
  }
  return null;
}

/** Only files that can actually be downloaded are offered in the chat. */
export const canDownload = (file: FileInfo, now = Date.now()) => fileUnavailableReason(file, now) === null;
