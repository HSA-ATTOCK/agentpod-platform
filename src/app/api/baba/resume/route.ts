import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import {
  babaGate,
  continueChoicesFor,
  loadConversation,
  monthlyLimitReached,
  notFound,
} from "@/lib/baba/conversations";
import { follow, followerResponse } from "@/lib/baba/follower";
import { memberContext } from "@/lib/baba/member-context";
import { errorMessage, getClaude } from "@/lib/baba/server";
import { carryFrom } from "@/lib/baba/model-switch";
import { recordCapRaise } from "@/lib/baba/workspace-controls";
import { pickContinueCents } from "@/lib/baba/continue-amounts";

import { appOrigin } from "@/lib/email/mailer";

export const maxDuration = 300;

/**
 * POST /api/baba/resume — the "Continue" button on a conversation paused at its spending cap.
 * Body: { conversationId, addCents? }
 *
 * Raises the session's cap by the amount picked on the card (`addCents`, one of continueChoicesFor;
 * otherwise the smallest: one more per-conversation amount from Settings → AI & spending).
 * Claude keeps the paused session's history and workspace, so the work continues exactly
 * where it stopped — nothing is redone or paid for twice.
 */
export async function POST(request: Request) {
  const gate = await babaGate({ write: true });
  if (!gate.ok) return gate.response;
  const { ctx } = gate;

  const { conversationId, addCents } = (await request.json().catch(() => ({}))) as { conversationId?: string; addCents?: unknown };
  const conversation = await loadConversation(ctx, conversationId);
  if (!conversation?.claude_session_id) return notFound();
  const sessionId = conversation.claude_session_id;

  const overLimit = await monthlyLimitReached(ctx);
  if (overLimit) return overLimit;

  const add = pickContinueCents(addCents, await continueChoicesFor(ctx));
  const claude = getClaude();

  // Work out the new cap before streaming, so problems come back as a normal error
  let newCapCents: number;
  // What the chat's earlier sessions spent (after a model switch): the chat's cap includes it
  let earlierCents = 0;
  try {
    const session = await claude.beta.sessions.retrieve(sessionId);
    if (session.status === "terminated") {
      return Response.json({ error: "This conversation has ended and can't be continued." }, { status: 409 });
    }
    if (session.status !== "idle") {
      return Response.json({ error: "Baba is still working on this task." }, { status: 409 });
    }
    // The new cap must be above what's been spent so far (which can be a little over the old cap)
    const spentCents = Number(session.usage.list_cost?.amount ?? session.budget?.max_list_cost.amount ?? "0");
    newCapCents = Math.ceil(spentCents) + add;
    earlierCents = carryFrom(session.metadata as Record<string, string> | undefined).earlierCents;
    conversation.earlier_cents = earlierCents;
  } catch (error) {
    return Response.json({ error: errorMessage(error) }, { status: 502 });
  }

  // Mark the paused task as running again
  const db = isAdminConfigured() ? (getSupabaseAdmin() as unknown as typeof ctx.supabase) : ctx.supabase;
  await db.from("conversations").update({ paused: false, cap_cents: earlierCents + newCapCents }).eq("id", conversation.id);
  const { data: task } = await ctx.supabase
    .from("tasks")
    .select("id")
    .eq("conversation_id", conversation.id)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (task) await db.from("tasks").update({ status: "running", cap_cents: earlierCents + newCapCents }).eq("id", task.id);
  await recordCapRaise({ workspaceId: conversation.workspace_id, conversationId: conversation.id, cents: add, automatic: false, userId: ctx.user.id });

  const owner = (await memberContext(conversation.workspace_id, ctx.user.id)) ?? ctx;
  const follower = await follow(
    {
      conversation,
      ctx: owner,
      origin: appOrigin(request),
      logName: "baba/resume",
      taskId: task?.id,
      async kickoff(id) {
        // Raising the budget resumes the paused work automatically
        await claude.beta.sessions.update(id, {
          budget: { type: "limit", max_list_cost: { amount: String(newCapCents), currency: "USD" } },
        });
      },
    },
    { takeOver: true },
  );
  if (!follower) return Response.json({ error: "Baba couldn't continue this task. Please try again." }, { status: 503 });
  return followerResponse(follower);
}
