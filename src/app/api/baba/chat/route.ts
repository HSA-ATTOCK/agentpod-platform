import { VOICE_NOTE } from "@/lib/talk";
import { takeUnsentComments } from "@/lib/chat/comments-server";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { syncSessionTools } from "@/lib/baba/agent-sync";
import {
  babaGate,
  conversationCapCents,
  loadConversation,
  monthlyLimitReached,
  notFound,
  withBusinessContext,
} from "@/lib/baba/conversations";
import { follow, followerResponse } from "@/lib/baba/follower";
import { memberContext } from "@/lib/baba/member-context";
import type { BabaChatRequest } from "@/lib/baba/protocol";
import { babaConfig, errorMessage, getClaude } from "@/lib/baba/server";
import { raiseSessionBudget } from "@/lib/baba/session-budget";
import { parseChatModel, type ChatModelChoice } from "@/lib/baba/chat-models";
import { earlierResources, sessionCarry, switchChatModel } from "@/lib/baba/model-switch";
import { handoverStart } from "@/lib/baba/fresh-chat";
import { clearChatPick } from "@/lib/baba/model-picks";
import { readChatTeam, saveChatTeam } from "@/lib/baba/agent-models";
import { currentTeamKey, teamKey } from "@/lib/baba/agent-models-core";
import { teamAgentFor } from "@/lib/baba/model-teams";
import { blockedAgentNames, blockedAgentsNote } from "@/lib/platform/limits";

import { MAX_ATTACHMENTS, safeFileName, verifyUpload } from "@/lib/baba/uploads";

const MAX_MESSAGE_CHARS = 100_000;
import { appOrigin } from "@/lib/email/mailer";
import { sessionTitle } from "@/lib/baba/session-title";
import { settleBeforeMessage, type WaitingEvent } from "@/lib/baba/waiting-steps";
import { declineForNewMessage } from "@/lib/baba/custom-tools";

// Long tasks stream for a while. (Vercel caps this by plan.)
export const maxDuration = 300;

/**
 * POST /api/baba/chat — body: { conversationId, text }
 * Sends the user's message to Baba and streams progress back as newline-delimited JSON.
 * Creates the conversation's Claude session (with its spending cap) on the first message.
 * The server follows the task to the end itself (src/lib/baba/follower.ts): closing the app
 * doesn't stop its tools, cost tracking or notifications.
 */
export async function POST(request: Request) {
  const gate = await babaGate({ write: true });
  if (!gate.ok) return gate.response;
  const { ctx } = gate;

  let body: BabaChatRequest;
  try {
    body = (await request.json()) as BabaChatRequest;
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
  if (rawAttachments.length > MAX_ATTACHMENTS) {
    return Response.json({ error: `You can attach up to ${MAX_ATTACHMENTS} files at a time.` }, { status: 400 });
  }
  // Only files this workspace uploaded (checked with the signed token from /api/baba/uploads)
  const attachments = rawAttachments.filter(
    (a) =>
      a &&
      typeof a.fileId === "string" &&
      typeof a.token === "string" &&
      typeof a.name === "string" &&
      verifyUpload(a.fileId, ctx.workspace.id, a.token),
  );
  if (attachments.length !== rawAttachments.length) {
    return Response.json({ error: "One of the attached files couldn't be verified. Please attach it again." }, { status: 400 });
  }

  const text =
    (typeof body.text === "string" ? body.text.trim() : "") ||
    (attachments.length > 0 ? "Please look at the attached file(s) and tell me what's in them." : "");
  if (!text) return Response.json({ error: "Message is empty." }, { status: 400 });
  // Detailed project briefs can be long (a full website spec is ~25,000 characters)
  if (text.length > MAX_MESSAGE_CHARS) {
    return Response.json(
      { error: `That message is too long (${text.length.toLocaleString("en-GB")} characters; the limit is ${MAX_MESSAGE_CHARS.toLocaleString("en-GB")}). Attach it as a .txt or .docx file instead.` },
      { status: 413 },
    );
  }

  const conversation = await loadConversation(ctx, body.conversationId);
  if (!conversation) return notFound();
  if (conversation.paused) {
    return Response.json(
      { error: "This conversation is paused at its spending cap. Click Continue to finish the task first." },
      { status: 409 },
    );
  }

  const overLimit = await monthlyLimitReached(ctx);
  if (overLimit) return overLimit;
  let capCents = conversationCapCents(ctx);

  // "Run now" on a workflow: link the task to it (only if this workspace can see it)
  let workflowId: string | null = null;
  if (typeof body.workflowId === "string" && /^[0-9a-f-]{36}$/i.test(body.workflowId)) {
    const { data: workflow } = await ctx.supabase
      .from("workflows")
      .select("id, cap_usd")
      .eq("id", body.workflowId)
      .eq("workspace_id", conversation.workspace_id)
      .maybeSingle();
    workflowId = workflow?.id ?? null;
    // A new conversation started by a workflow uses the workflow's own cap
    if (workflow && !conversation.claude_session_id) {
      // Never above the workspace's cap per conversation
      capCents = Math.min(Math.max(1, Math.round(Number(workflow.cap_usd) * 100)), capCents);
    }
  }

  // One row per request, for the Activity page
  const { data: task, error: taskError } = await ctx.supabase
    .from("tasks")
    .insert({
      workspace_id: conversation.workspace_id,
      conversation_id: conversation.id,
      created_by: ctx.user.id,
      workflow_id: workflowId,
      request: text.slice(0, 2000),
      cap_cents: capCents,
    })
    .select("id")
    .single();
  if (taskError) {
    console.error("[baba/chat] task", taskError.message);
    return Response.json({ error: "Couldn't save this task. Please try again." }, { status: 500 });
  }

  const claude = getClaude();
  const { environmentId } = babaConfig();
  let isFirstMessage = false;
  // Set when this message moves the chat to another model (a new session that needs the conversation so far)
  let switchPreamble: string | null = null;
  // Set on the first message of a chat that continues an earlier one
  let handoverPreamble: string | null = null;

  const blockedAgents = await blockedAgentNames(ctx.supabase, ctx.workspace.limits);
  // The person's own background identity: a browser sign-in expires after an hour, tasks run longer
  const owner = (await memberContext(conversation.workspace_id, ctx.user.id)) ?? ctx;
  const follower = await follow(
    {
      conversation,
      ctx: owner,
      origin: appOrigin(request),
      logName: "baba/chat",
      taskId: task.id,
      async prepare(emit) {
        // One Claude session per conversation, with a spending cap
        let sessionId = conversation.claude_session_id;
        // The models picked in this chat for single agents, and the models its session runs on (lib/baba/agent-models)
        const team = await readChatTeam(conversation.id);
        // A specialist's model changed in this chat since its session started: carry on in a new session
        // on the new models (the chat's own model stays). If that can't happen now (Baba is waiting for an
        // OK, say), the message goes to the chat as it is and the change waits for a later message.
        let teamSwitch: ChatModelChoice | null | undefined;
        if (sessionId && body.switchModel !== true && team.available) {
          const chatModel = team.chatModel ?? parseChatModel(body.currentModel);
          if (currentTeamKey(team.teamKey, chatModel) !== teamKey(chatModel, team.picks)) teamSwitch = chatModel;
        }
        if (sessionId && (body.switchModel === true || teamSwitch !== undefined)) {
          // The model was changed part-way through the chat: carry on in a new session on that model
          const db = isAdminConfigured() ? (getSupabaseAdmin() as unknown as typeof ctx.supabase) : ctx.supabase;
          const picked = teamSwitch !== undefined ? teamSwitch : parseChatModel(body.model);
          const switchTo = () =>
            switchChatModel({
              ctx,
              db,
              conversation: { ...conversation, claude_session_id: sessionId! },
              agent: () => teamAgentFor(picked, team.picks),
              environmentId: environmentId!,
              capCents,
              title: sessionTitle(text),
              text,
            });
          const switched = teamSwitch === undefined ? await switchTo() : await switchTo().catch((error) => {
            console.log("[baba/chat] a chat's new models wait for a later message:", errorMessage(error));
            return null;
          });
          if (switched) {
          if (team.available) await saveChatTeam(conversation.id, picked, teamKey(picked, team.picks));
          sessionId = switched.sessionId;
          switchPreamble = switched.preamble;
          conversation.claude_session_id = sessionId;
          conversation.earlier_cents = switched.carry.earlierCents;
          conversation.cost_cents = switched.carry.earlierCents;
          conversation.cap_cents = switched.carry.earlierCents + switched.budgetCents;
          // The pick waiting for this message has been used (other devices stop showing "switching")
          if (teamSwitch === undefined) await clearChatPick(conversation.id);
          }
        } else if (!sessionId) {
          isFirstMessage = true;
          // The model and effort picked under the message box, if any; otherwise Baba's usual setting
          const picked = parseChatModel(body.model);
          // Baba and every specialist on the chat's models (or the admin's), see lib/baba/model-teams
          const agent = await teamAgentFor(picked, team.picks);
          // A chat that continues an earlier one ("Continue in a fresh chat"): its summary and files
          const handover = await handoverStart(ctx, conversation.id).catch(() => null);
          const create = (withFiles: boolean) =>
            claude.beta.sessions.create({
              agent,
              environment_id: environmentId!,
              title: sessionTitle(text),
              budget: { type: "limit", max_list_cost: { amount: String(capCents), currency: "USD" } },
              metadata: { workspace_id: conversation.workspace_id, conversation_id: conversation.id },
              ...(withFiles && handover?.files.length ? { resources: earlierResources(handover.files) } : {}),
            });
          let session;
          let filesCarried = Boolean(handover?.files.length);
          try {
            session = await create(true);
          } catch (error) {
            if (!filesCarried) throw error;
            // A file that can't be attached never stops the chat: carry on without the files
            console.error("[baba/chat] couldn't carry the earlier chat's files:", errorMessage(error));
            session = await create(false);
            filesCarried = false;
          }
          if (handover) handoverPreamble = handover.preamble(filesCarried);
          sessionId = session.id;
          if (team.available) await saveChatTeam(conversation.id, picked, teamKey(picked, team.picks));
          const db = isAdminConfigured() ? (getSupabaseAdmin() as unknown as typeof ctx.supabase) : ctx.supabase;
          const { error } = await db
            .from("conversations")
            .update({ claude_session_id: sessionId, cap_cents: capCents })
            .eq("id", conversation.id);
          if (error) throw new Error(`Couldn't link the conversation: ${error.message}`);
        }
        else {
          // An older conversation: give it Baba's latest tools (e.g. after npm run baba:setup)
          await syncSessionTools(sessionId);
          // ...and the workspace's current cap per conversation if it has been raised since
          // (workflow runs keep their own cap, which is set when they start)
          if (!workflowId) {
            const existing = sessionId;
            // After a model switch the session's budget is the chat's cap minus what earlier sessions spent
            const earlier = (await sessionCarry(existing)).earlierCents;
            const known = conversation.cap_cents === null ? null : conversation.cap_cents - earlier;
            const raised = await raiseSessionBudget(claude.beta.sessions, existing, capCents - earlier, known).catch((error) => {
              console.error("[baba/chat] raising the cap", errorMessage(error));
              return null; // the chat still runs, with the cap it had
            });
            if (raised !== null) {
              const db = isAdminConfigured() ? (getSupabaseAdmin() as unknown as typeof ctx.supabase) : ctx.supabase;
              await db.from("conversations").update({ cap_cents: earlier + raised }).eq("id", conversation.id);
            }
          }
        }
        // An approval card still waiting (or another step): your new message replaces it. Claude takes
        // nothing else until those steps are answered, so they're answered first, as skipped, and
        // Claude's reaction is waited for before following starts (lib/baba/waiting-steps)
        if (!isFirstMessage && !switchPreamble) {
          const existing = sessionId;
          const settled = await settleBeforeMessage({
            events: () => claude.beta.sessions.events.list(existing, { order: "desc" }) as unknown as AsyncIterable<WaitingEvent>,
            send: async (events) => {
              await claude.beta.sessions.events.send(existing, { events } as unknown as Parameters<typeof claude.beta.sessions.events.send>[1]);
            },
            decline: (toolUseId) =>
              declineForNewMessage({ workspaceId: conversation.workspace_id, conversationId: conversation.id, sessionId: existing, toolUseId, ctx: owner }),
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          });
          if (settled.busy.length) {
            throw new Error("Baba is still doing a step you approved (a deploy or upload, for example). Wait until its card says it's finished, or press Stop, then send your message again.");
          }
          if (settled.skipped.length) {
            emit({ type: "step", id: `skipped-${Date.now()}`, label: "Skipped what was waiting for your OK: you sent a new message", status: "done" });
          }
        }
        emit({ type: "session", sessionId });
        return sessionId;
      },
      async kickoff(sessionId) {
        // The first message of a conversation carries the workspace's "About your business" notes
        let message = isFirstMessage
          ? await withBusinessContext(ctx.supabase, conversation.workspace_id, handoverPreamble ? `${handoverPreamble}\n\n---\n\nMy new message:\n${text}` : text)
          : switchPreamble
            ? // A new session after a model switch: the business notes and the conversation so far come first
              await withBusinessContext(ctx.supabase, conversation.workspace_id, `${switchPreamble}\n\n---\n\nMy new message:\n${text}`)
            : text;
        // Attached files: mounted in the agents' workspace (for code and the specialists),
        // and images/PDFs also shown to Baba directly
        type Block = { type: "text"; text: string } | { type: "image" | "document"; source: { type: "file"; file_id: string } };
        const blocks: Block[] = [];
        if (attachments.length > 0) {
          const paths: string[] = [];
          for (const file of attachments) {
            const path = `/mnt/session/uploads/${file.fileId.slice(-8)}-${safeFileName(file.name)}`;
            await claude.beta.sessions.resources.add(sessionId, { type: "file", file_id: file.fileId, mount_path: path });
            paths.push(`- ${file.name}: ${path}`);
            if (file.mimeType.startsWith("image/")) blocks.push({ type: "image", source: { type: "file", file_id: file.fileId } });
            else if (file.mimeType === "application/pdf") blocks.push({ type: "document", source: { type: "file", file_id: file.fileId } });
          }
          message += `\n\n[Files I attached, available in your workspace (read-only; copy before editing):\n${paths.join("\n")}]`;
        }
        // Comments teammates left on earlier replies, not sent to Baba yet
        message += await takeUnsentComments(conversation.id).catch(() => "");
        message += blockedAgentsNote(blockedAgents);
        // Talk mode: the answer is read out loud
        if (body.voice === true) message += VOICE_NOTE;
        await claude.beta.sessions.events.send(sessionId, {
          events: [{ type: "user.message", content: [...blocks, { type: "text", text: message }] }],
        });
      },
    },
    { takeOver: true },
  );
  if (!follower) return Response.json({ error: "Baba couldn't start this task. Please try again." }, { status: 503 });
  return followerResponse(follower);
}
