import { babaGate, loadConversation, notFound } from "@/lib/baba/conversations";
import { followConversation, followerResponse, liveFollower } from "@/lib/baba/follower";
import { streamTurn } from "@/lib/baba/stream-turn";
import { blockedAgentNames } from "@/lib/platform/limits";

import { appOrigin } from "@/lib/email/mailer";

export const maxDuration = 300;

/**
 * POST /api/baba/watch — open a chat whose task may still be running, or reconnect after the
 * connection dropped. Body: { conversationId }
 * Replays what Baba did since the last message, then keeps streaming live.
 * Starts no new work and costs nothing extra.
 */
export async function POST(request: Request) {
  const gate = await babaGate({ write: false });
  if (!gate.ok) return gate.response;
  const { ctx } = gate;

  const { conversationId } = (await request.json().catch(() => ({}))) as { conversationId?: string };
  const conversation = await loadConversation(ctx, conversationId);
  if (!conversation?.claude_session_id) return notFound();
  const sessionId = conversation.claude_session_id;

  // This server already follows the task: watch along
  const live = liveFollower(conversation.id);
  if (live) return followerResponse(live);

  // Nobody follows it on this server: follow it here (as the person who started it), unless
  // another server already does
  const follower = await followConversation(conversation, ctx, appOrigin(request));
  if (follower) return followerResponse(follower);

  // Another server follows it (or nobody here may act on it): just show what's happening
  const blockedAgents = await blockedAgentNames(ctx.supabase, ctx.workspace.limits);
  return streamTurn({
    request,
    logName: "baba/watch",
    blockedAgents,
    catchUp: true,
    async prepare() {
      return sessionId;
    },
  });
}
