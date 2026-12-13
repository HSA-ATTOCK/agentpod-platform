import { after } from "next/server";
import { babaGate, loadConversation, notFound, type ConversationRow } from "@/lib/baba/conversations";
import { decidePendingTool } from "@/lib/baba/custom-tools";
import { followConversation } from "@/lib/baba/follower";
import { errorMessage, getClaude } from "@/lib/baba/server";
import { appOrigin } from "@/lib/email/mailer";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { AppContext } from "@/lib/data/context";
import { createTrust, trustOffer, type TrustDuration } from "@/lib/baba/trusted-actions";

const DURATIONS = new Set<TrustDuration>(["hour", "day", "always"]);

/**
 * "Approve, and allow this for…": after an approval, lets Baba do the same kind of step for the
 * same project or domain without asking (owners and admins only; see lib/baba/trusted-actions).
 * What is trusted comes from the stored step, never from the browser.
 */
async function trustAfterApproval(ctx: AppContext, toolUseId: string, duration: TrustDuration) {
  if (!isAdminConfigured()) return { trustError: "Trusted actions need SUPABASE_SECRET_KEY on the server." };
  const { data: row } = await getSupabaseAdmin().from("tool_approvals").select("tool_name, input, workspace_id").eq("tool_use_id", toolUseId).maybeSingle();
  const offer = row && row.workspace_id === ctx.workspace.id ? trustOffer(row.tool_name, (row.input ?? {}) as Record<string, unknown>) : null;
  if (!offer) return { trustError: "This kind of step can't be trusted, so Baba will keep asking." };
  const made = await createTrust(ctx, offer, duration);
  return made.ok ? { trustedUntil: made.rule.expiresAt, trustLabel: made.rule.label } : { trustError: made.error };
}

/**
 * Baba carries on once a decision is in: follow it on the server straight away, so its next
 * steps (tools, the next approval, the result) happen and notify even with the app closed.
 */
function followAfterDecision(conversation: ConversationRow, ctx: AppContext, origin: string) {
  after(async () => {
    try {
      await followConversation(conversation, ctx, origin);
    } catch (error) {
      console.error("[baba/confirm] follow", error);
    }
  });
}

/**
 * POST /api/baba/confirm — the user's answer to an approval card.
 * Body: { conversationId, toolUseId, allow, workspaceId?, trust?: "hour" | "day" | "always" }
 * For connected tools (send email, create event…) this runs the action on approval.
 */
export async function POST(request: Request) {
  const { conversationId, toolUseId, allow, workspaceId, trust } = (await request.json().catch(() => ({}))) as {
    conversationId?: string;
    toolUseId?: string;
    allow?: boolean;
    workspaceId?: string;
    trust?: unknown;
  };
  // workspaceId: sent by a notification's Approve button, which may belong to a workspace other than
  // the one open in the app. Only a workspace the person is a member of is used, with their role in it.
  const gate = await babaGate({ write: true, workspaceId });
  if (!gate.ok) return gate.response;

  if (typeof toolUseId !== "string" || !toolUseId || typeof allow !== "boolean") {
    return Response.json({ error: "Missing toolUseId or allow." }, { status: 400 });
  }
  const trustFor = allow && typeof trust === "string" && DURATIONS.has(trust as TrustDuration) ? (trust as TrustDuration) : null;
  const conversation = await loadConversation(gate.ctx, conversationId);
  if (!conversation?.claude_session_id) return notFound();

  try {
    // A pending connected-tool action (send email, create event…)
    const decided = await decidePendingTool({
      workspaceId: conversation.workspace_id,
      conversationId: conversation.id,
      sessionId: conversation.claude_session_id,
      toolUseId,
      allow,
      ctx: gate.ctx,
    });
    if (decided) {
      followAfterDecision(conversation, gate.ctx, appOrigin(request));
      // Approved (even if the step itself then failed): the trust asked for applies to next time
      const trusted = trustFor && !("decided" in decided) ? await trustAfterApproval(gate.ctx, toolUseId, trustFor) : {};
      return decided.ok
        ? Response.json({ ok: true, message: decided.message, ...trusted, ...("undo" in decided && decided.undo ? { undo: decided.undo } : {}) })
        : Response.json({ error: decided.message, decided: "decided" in decided ? decided.decided : undefined }, { status: 409 });
    }

    // Otherwise a built-in tool waiting for permission
    await getClaude().beta.sessions.events.send(conversation.claude_session_id, {
      events: [{ type: "user.tool_confirmation", tool_use_id: toolUseId, result: allow ? "allow" : "deny" }],
    });
    if (isAdminConfigured()) {
      await getSupabaseAdmin().from("tasks").update({ status: "running" }).eq("conversation_id", conversation.id).eq("status", "needs_approval");
    }
    followAfterDecision(conversation, gate.ctx, appOrigin(request));
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: errorMessage(error) }, { status: 502 });
  }
}
