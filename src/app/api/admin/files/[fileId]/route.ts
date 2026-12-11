import { after, type NextRequest } from "next/server";
import { fileUnavailableReason } from "@/lib/baba/files";
import { errorMessage, getClaude } from "@/lib/baba/server";
import { findSessionFile } from "@/lib/baba/session-files";
import { adminGate } from "@/lib/platform/admin";
import { isId, recordAdminView } from "@/lib/platform/admin-workspace";

/**
 * GET /api/admin/files/[fileId]?conversation=<id>
 * Platform admins download a file Baba made in any workspace (Admin → Workspaces). Always sent as
 * a download, never shown in the browser: a customer's HTML or SVG file must not run on the
 * admin's own site. Every download is recorded in the audit log.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/admin/files/[fileId]">) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;

  const { fileId } = await ctx.params;
  const conversationId = request.nextUrl.searchParams.get("conversation");
  if (!isId(conversationId) || !/^[\w-]{1,200}$/.test(fileId)) return message("This file wasn't found.", 404);
  const { data: conversation } = await gate.ctx.db.from("conversations").select("id, workspace_id, claude_session_id").eq("id", conversationId).maybeSingle();
  if (!conversation?.claude_session_id) return message("This file's chat no longer exists.", 404);

  try {
    const file = await findSessionFile(conversation.claude_session_id, fileId);
    const reason = fileUnavailableReason(file);
    if (!file || reason) return message(reason ?? "This file wasn't found.", 404);
    const download = await getClaude().beta.files.download(fileId);
    after(() => recordAdminView(gate.ctx, "admin.file_downloaded", conversation.workspace_id, { type: "file", id: fileId }));
    return new Response(download.body, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${file.filename.replace(/[^\w.\- ]+/g, "_")}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[admin/files]", error);
    return message(`Baba couldn't fetch this file just now (${errorMessage(error).slice(0, 200)}). Try again in a minute.`, 502);
  }
}

function message(text: string, status: number) {
  return new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
}
