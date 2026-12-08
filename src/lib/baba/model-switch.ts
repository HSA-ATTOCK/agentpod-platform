import "server-only";
import type { AppContext } from "@/lib/data/context";
import type { ChatItem } from "@/types/chat";
import type { ChatModelChoice } from "./chat-models";
import { getClaude, listSessionFiles } from "./server";

/**
 * Changing a chat's model part-way through.
 *
 * Claude fixes a session's model when the session starts, so a chat that changes model carries on
 * in a NEW Claude session on the new model. The chat itself stays the same for the person. To make
 * the switch seamless:
 * - the new session gets the conversation so far (written into the first message) and the files
 *   Baba made earlier (mounted read-only under /mnt/session/uploads/earlier/);
 * - the chat's spending carries on: the new session's budget is what's left of the chat's cap, and
 *   the chat's cost keeps counting from what the earlier sessions spent.
 *
 * What the earlier sessions spent and which they were is kept on the new session itself (its
 * metadata, set by this server only), so no database change is needed:
 *   earlier_cents     what all earlier sessions of the chat spent, in cents
 *   earlier_sessions  their ids, oldest first (the last 12), so their files can still be downloaded
 */

const MAX_EARLIER_SESSIONS = 12;
const MAX_CARRIED_FILES = 40;
const MAX_HISTORY_CHARS = 40_000;
const MAX_ITEM_CHARS = 4_000;

export type Carry = { earlierCents: number; earlierSessions: string[] };

/** Reads the carry-over from a session's metadata (nothing for a chat that never switched). */
export function carryFrom(metadata: Record<string, string> | null | undefined): Carry {
  const cents = Number(metadata?.earlier_cents ?? 0);
  return {
    earlierCents: Number.isFinite(cents) && cents > 0 ? Math.round(cents) : 0,
    earlierSessions: (metadata?.earlier_sessions ?? "").split(",").filter((id) => /^[\w-]{6,80}$/.test(id)),
  };
}

// Sessions don't change their metadata after they start, so this is safe to remember
const carryCache = new Map<string, Carry>();

/** The carry-over of a chat's current session (cached). Never throws: no carry-over on errors. */
export async function sessionCarry(sessionId: string | null | undefined): Promise<Carry> {
  if (!sessionId) return { earlierCents: 0, earlierSessions: [] };
  const known = carryCache.get(sessionId);
  if (known) return known;
  try {
    const session = await getClaude().beta.sessions.retrieve(sessionId);
    const carry = carryFrom(session.metadata as Record<string, string> | undefined);
    if (carryCache.size > 5000) carryCache.clear();
    carryCache.set(sessionId, carry);
    return carry;
  } catch {
    return { earlierCents: 0, earlierSessions: [] };
  }
}

export type EarlierFile = { id: string; name: string };

/** A file name that's safe as a path in the agents' workspace. */
export const safeName = (name: string) => name.replace(/[^\w.\- ]+/g, "_").slice(0, 120);

/**
 * The files Baba made in a chat's sessions (newest version of each name), from the latest
 * sessions first, to bring into a new session. `sessionIds` oldest first.
 */
export async function earlierFiles(sessionIds: string[]): Promise<EarlierFile[]> {
  const files: EarlierFile[] = [];
  const seen = new Set<string>();
  for (const id of [...sessionIds].reverse().slice(0, 3)) {
    const list = await listSessionFiles(id).catch(() => []);
    for (const f of list) {
      if (seen.has(f.filename) || files.length >= MAX_CARRIED_FILES) continue;
      seen.add(f.filename);
      files.push({ id: f.id, name: f.filename });
    }
  }
  return files;
}

/** Mounts the earlier files read-only at /mnt/session/uploads/earlier/ in a new session. */
export function earlierResources(files: EarlierFile[]) {
  return files.map((f) => ({ type: "file" as const, file_id: f.id, mount_path: `/earlier/${safeName(f.name)}` }));
}

/** Tells Baba where the earlier files are (or that they couldn't be brought over). */
export function earlierFilesNote(files: EarlierFile[], carried: boolean, where = "earlier in this chat") {
  if (!files.length) return "";
  return carried
    ? `Files you made ${where} are at /mnt/session/uploads/earlier/ (read-only; copy one before changing it, and save new or changed files to /mnt/session/outputs/ as usual): ${files.map((f) => safeName(f.name)).join(", ")}.`
    : `Files you made ${where} couldn't be brought over; ask me to attach any you need.`;
}

/** One line of the conversation so far, as plain text. */
function itemText(item: ChatItem): string | null {
  switch (item.type) {
    case "user": {
      const files = item.attachments.length ? ` [attached: ${item.attachments.map((a) => a.name).join(", ")}]` : "";
      return `ME: ${item.text}${files}`;
    }
    case "markdown":
    case "text":
      return `BABA: ${item.text}`;
    case "answer":
      return `BABA: ${item.blocks
        .map((b) => (b.type === "list" ? b.items.map((i) => `- ${i.lead ? `${i.lead}: ` : ""}${i.text}`).join("\n") : b.type === "table" ? `[table: ${b.columns.join(" | ")}]` : b.text))
        .join("\n")}`;
    case "progress":
      return `BABA'S STEPS (${item.title}): ${item.steps.map((s) => `${s.label} [${s.status}]`).join("; ")}`;
    case "file":
      return `BABA MADE A FILE: ${item.file.name}`;
    case "approval":
      return `APPROVAL (${item.status}): send email to ${item.to}, subject "${item.subject}"`;
    case "tool_approval":
      return `APPROVAL (${item.status}): ${item.toolName}`;
    case "handover":
      return item.direction === "in" && item.summary ? `SUMMARY OF THE EARLIER CHAT "${item.otherTitle}":\n${item.summary}` : null;
    default:
      return null;
  }
}

/** The conversation so far as text, newest kept when it's long. */
export function historyText(items: ChatItem[]) {
  const lines: string[] = [];
  let total = 0;
  for (const item of [...items].reverse()) {
    let line = itemText(item);
    if (!line) continue;
    if (line.length > MAX_ITEM_CHARS) line = `${line.slice(0, MAX_ITEM_CHARS)}… [shortened]`;
    if (total + line.length > MAX_HISTORY_CHARS) {
      lines.push("[…earlier messages left out to keep this short]");
      break;
    }
    lines.push(line);
    total += line.length;
  }
  return lines.reverse().join("\n\n");
}

/**
 * Starts the chat's new session on the picked model (null: Baba's usual setting).
 * Returns the new session's id and the text to put before the person's message.
 */
export async function switchChatModel(input: {
  ctx: AppContext;
  db: AppContext["supabase"];
  conversation: { id: string; workspace_id: string; claude_session_id: string; cap_cents: number | null };
  picked: ChatModelChoice | null;
  agentId: string;
  environmentId: string;
  /** The workspace's cap per conversation, in cents (for chats saved without a cap). */
  capCents: number;
  title: string;
  /** The message being sent now (left out of the history if it was already saved there). */
  text: string;
}) {
  const claude = getClaude();
  const old = await claude.beta.sessions.retrieve(input.conversation.claude_session_id);
  if (old.status === "running") throw new Error("Baba is still working on this chat. Wait for it to finish (or press Stop), then send your message again.");
  // A step's answer must reach this session: an approval waiting, or an approved deploy still running
  const { hasOpenApproval } = await import("./custom-tools");
  if (await hasOpenApproval(input.conversation.id, old.id)) {
    throw new Error("A step in this chat is waiting for your OK (or still running after it). Answer it and let it finish, then change the model.");
  }
  const before = carryFrom(old.metadata as Record<string, string> | undefined);
  const oldSpent = Math.max(0, Math.round(Number(old.usage?.list_cost?.amount ?? 0)));
  const carry: Carry = {
    earlierCents: before.earlierCents + oldSpent,
    earlierSessions: [...before.earlierSessions, old.id].slice(-MAX_EARLIER_SESSIONS),
  };
  // The chat keeps its cap: the new session may spend what's left of it
  const chatCap = input.conversation.cap_cents ?? input.capCents;
  const budgetCents = Math.max(1, chatCap - carry.earlierCents);

  const files = await earlierFiles(carry.earlierSessions);

  const create = (withFiles: boolean) =>
    claude.beta.sessions.create({
      agent: input.picked ? { type: "agent_with_overrides", id: input.agentId, model: { id: input.picked.model, effort: input.picked.effort } } : input.agentId,
      environment_id: input.environmentId,
      title: input.title,
      budget: { type: "limit", max_list_cost: { amount: String(budgetCents), currency: "USD" } },
      metadata: {
        workspace_id: input.conversation.workspace_id,
        conversation_id: input.conversation.id,
        earlier_cents: String(carry.earlierCents),
        earlier_sessions: carry.earlierSessions.join(","),
      },
      ...(withFiles && files.length ? { resources: earlierResources(files) } : {}),
    });
  let session;
  let filesCarried = files.length > 0;
  try {
    session = await create(true);
  } catch (error) {
    if (!files.length) throw error;
    // A file that can't be attached never stops the switch: carry on without the files
    console.error("[baba/model-switch] couldn't carry the earlier files:", error instanceof Error ? error.message : error);
    session = await create(false);
    filesCarried = false;
  }
  carryCache.set(session.id, carry);

  const { error } = await input.db
    .from("conversations")
    .update({ claude_session_id: session.id, cap_cents: carry.earlierCents + budgetCents, cost_cents: carry.earlierCents })
    .eq("id", input.conversation.id);
  if (error) throw new Error(`Couldn't switch the chat's model: ${error.message}`);

  // The conversation so far, for the new session
  const { data: rows } = await input.ctx.supabase
    .from("conversation_items")
    .select("data")
    .eq("conversation_id", input.conversation.id)
    .order("position", { ascending: true });
  const items = ((rows ?? []) as { data: unknown }[]).map((r) => r.data as ChatItem);
  const last = items.findLast((i) => i.type === "user");
  if (last?.type === "user" && last.text.trim() === input.text.trim()) items.splice(items.lastIndexOf(last), 1);
  const history = historyText(items);
  const fileNote = earlierFilesNote(files, filesCarried);
  const preamble = [
    "[This chat has just switched to a different AI model, so you're continuing it in a fresh workspace. Below is the conversation so far (oldest first; it may be shortened). It's the record of this chat: carry on from it naturally, without repeating finished work.",
    fileNote,
    "]",
    "",
    "<conversation_so_far>",
    history || "(no earlier messages)",
    "</conversation_so_far>",
  ]
    .filter((line) => line !== "")
    .join("\n");
  return { sessionId: session.id, carry, budgetCents, preamble };
}
