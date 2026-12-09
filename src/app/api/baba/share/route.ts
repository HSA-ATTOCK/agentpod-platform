import type { NextRequest } from "next/server";
import { babaGate } from "@/lib/baba/conversations";
import type { AppContext } from "@/lib/data/context";
import { serverOrigin } from "@/lib/origin";
import { audit } from "@/lib/platform/account";
import { newShareToken } from "@/lib/replay";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = { "Cache-Control": "no-store" };
const fail = (error: string, status: number) => Response.json({ error }, { status, headers });

/**
 * Replay links for a chat (Ask Baba → chat menu → "Share replay link").
 * GET ?conversation=<id>: the chat's working link, if any. POST { conversation }: makes a new link
 * (stopping the old one). DELETE ?conversation=<id>: stops the link.
 * Owners and admins can share any chat in the workspace; members only the chats they started.
 */
async function shareable(ctx: AppContext, conversationId: unknown) {
  if (typeof conversationId !== "string" || !UUID.test(conversationId)) return null;
  const { data } = await ctx.supabase.from("conversations").select("id, created_by").eq("id", conversationId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!data) return null;
  const manager = ctx.workspace.role === "owner" || ctx.workspace.role === "admin";
  return { id: data.id, allowed: manager || data.created_by === ctx.user.id };
}

const linkFor = (token: string) => `${serverOrigin()}/replay/${token}`;

// The table comes from a migration the person deploying runs by hand; say which one if it's missing.
const isMissing = (error: { code?: string; message?: string } | null) =>
  Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message ?? "")));
const NOT_SET_UP = "Replay links need a database update first: run supabase/migrations/20261229090000_conversation_shares.sql in the Supabase SQL editor.";

export async function GET(request: NextRequest) {
  const gate = await babaGate({ write: false });
  if (!gate.ok) return gate.response;
  const chat = await shareable(gate.ctx, request.nextUrl.searchParams.get("conversation"));
  if (!chat) return fail("Conversation not found.", 404);
  if (!isAdminConfigured()) return Response.json({ share: null, canShare: false }, { headers });
  const { data, error } = await getSupabaseAdmin()
    .from("conversation_shares")
    .select("token, created_at, views")
    .eq("conversation_id", chat.id)
    .is("revoked_at", null)
    .maybeSingle();
  return Response.json(
    {
      share: data ? { url: linkFor(data.token), createdAt: data.created_at, views: data.views ?? 0 } : null,
      canShare: chat.allowed && gate.ctx.workspace.role !== "viewer",
      ...(isMissing(error) ? { notice: NOT_SET_UP } : {}),
    },
    { headers },
  );
}

export async function POST(request: NextRequest) {
  const gate = await babaGate({ write: true });
  if (!gate.ok) return gate.response;
  const body = (await request.json().catch(() => null)) as { conversation?: unknown } | null;
  const chat = await shareable(gate.ctx, body?.conversation);
  if (!chat) return fail("Conversation not found.", 404);
  if (!chat.allowed) return fail("Only the person who started this chat, or a workspace owner or admin, can share it.", 403);
  if (!isAdminConfigured()) return fail("Replay links aren't set up on this server yet (the server's SUPABASE_SECRET_KEY is missing).", 503);
  const db = getSupabaseAdmin();
  const now = new Date().toISOString();
  const stopped = await db.from("conversation_shares").update({ revoked_at: now }).eq("conversation_id", chat.id).is("revoked_at", null);
  if (isMissing(stopped.error)) return fail(NOT_SET_UP, 503);
  const token = newShareToken();
  const { error } = await db.from("conversation_shares").insert({ token, workspace_id: gate.ctx.workspace.id, conversation_id: chat.id, created_by: gate.ctx.user.id });
  if (error) return isMissing(error) ? fail(NOT_SET_UP, 503) : fail("Couldn't make the link. Try again.", 500);
  await audit({ actorId: gate.ctx.user.id, actorEmail: gate.ctx.user.email, workspaceId: gate.ctx.workspace.id, action: "conversation.shared", targetType: "conversation", targetId: chat.id }).catch(() => {});
  return Response.json({ share: { url: linkFor(token), createdAt: now, views: 0 } }, { headers });
}

export async function DELETE(request: NextRequest) {
  const gate = await babaGate({ write: true });
  if (!gate.ok) return gate.response;
  const chat = await shareable(gate.ctx, request.nextUrl.searchParams.get("conversation"));
  if (!chat) return fail("Conversation not found.", 404);
  if (!chat.allowed) return fail("Only the person who started this chat, or a workspace owner or admin, can stop its link.", 403);
  if (!isAdminConfigured()) return fail("Replay links aren't set up on this server yet.", 503);
  await getSupabaseAdmin().from("conversation_shares").update({ revoked_at: new Date().toISOString() }).eq("conversation_id", chat.id).is("revoked_at", null);
  await audit({ actorId: gate.ctx.user.id, actorEmail: gate.ctx.user.email, workspaceId: gate.ctx.workspace.id, action: "conversation.share_stopped", targetType: "conversation", targetId: chat.id }).catch(() => {});
  return Response.json({ share: null }, { headers });
}
