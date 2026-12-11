import "server-only";
import { sessionCarry } from "./model-switch";
import { listSessionFiles } from "./server";

/**
 * A file from a chat's Claude session. A chat that changed model carries on in a new session, so
 * its earlier files are looked for in the earlier sessions too.
 */
export async function findSessionFile(sessionId: string, fileId: string) {
  let file = (await listSessionFiles(sessionId)).find((f) => f.id === fileId);
  if (!file) {
    for (const earlier of (await sessionCarry(sessionId)).earlierSessions.reverse()) {
      file = (await listSessionFiles(earlier).catch(() => [])).find((f) => f.id === fileId);
      if (file) break;
    }
  }
  return file;
}
