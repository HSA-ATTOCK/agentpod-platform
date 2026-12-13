/**
 * Baba support (a platform administrator) joins a customer's workspace to use its chats like a
 * member. The pure rules; the server side is ./support-access.ts.
 */

/** How long support access lasts before Baba's server removes it (joining again renews it). */
export const SUPPORT_HOURS = 24;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function supportExpiry(now = new Date()) {
  return new Date(now.getTime() + SUPPORT_HOURS * 3_600_000);
}

/**
 * What joining does. A real member (no support row) is left alone: their own membership is never
 * touched. Someone already in through support gets 24 more hours.
 */
export function joinPlan({ role, support }: { role: string | null; support: boolean }): "already_member" | "renew" | "join" {
  if (role && !support) return "already_member";
  if (role && support) return "renew";
  return "join";
}

/** The Ask screen in that workspace (the app switches to it), optionally on one chat. */
export function supportChatLink(workspaceId: string, chatId?: string) {
  return `/ask?ws=${workspaceId}${chatId && UUID.test(chatId) ? `&c=${chatId}` : ""}`;
}

/** The notice each owner gets (in the app and by email). */
export function supportNotice({ adminName, workspaceName, expiresAt }: { adminName: string; workspaceName: string; expiresAt: Date }) {
  const until = expiresAt.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  return {
    title: `Baba support joined ${workspaceName}`.slice(0, 150),
    message:
      `${adminName} from Baba support joined your workspace to help. They can see and use your chats like a member, ` +
      `until ${until} UTC at the latest. Messages they send are marked "Baba support". ` +
      `They can't change your team, billing or settings. To remove them sooner, go to Settings → Team.`,
  };
}
