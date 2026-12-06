import type { NextRequest } from "next/server";
import { babaGate, loadConversation, notFound } from "@/lib/baba/conversations";
import { INLINE_IMAGE_TYPES } from "@/lib/baba/client";
import { errorMessage, getClaude, listSessionFiles } from "@/lib/baba/server";

/**
 * GET /api/baba/files/[fileId]?conversation=<id>
 * Downloads a file Baba created. Only files from a conversation the user can see are served.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/baba/files/[fileId]">) {
  const gate = await babaGate({ write: false });
  if (!gate.ok) return gate.response;

  const { fileId } = await ctx.params;
  const conversation = await loadConversation(gate.ctx, request.nextUrl.searchParams.get("conversation"));
  if (!conversation?.claude_session_id) return notFound();

  try {
    const claude = getClaude();
    const file = (await listSessionFiles(conversation.claude_session_id)).find((f) => f.id === fileId);
    if (!file) return Response.json({ error: "File not found." }, { status: 404 });

    const download = await claude.beta.files.download(fileId);
    const safeName = file.filename.replace(/[^\w.\- ]+/g, "_");
    // ?inline=1 shows a picture in the chat; only plain image types, with the type set from the name, never sniffed
    const imageType = INLINE_IMAGE_TYPES[file.filename.split(".").pop()?.toLowerCase() ?? ""];
    const inline = request.nextUrl.searchParams.get("inline") === "1" && Boolean(imageType);
    return new Response(download.body, {
      headers: {
        "Content-Type": inline ? imageType : (download.headers.get("content-type") ?? "application/octet-stream"),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${safeName}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": inline ? "private, max-age=3600" : "no-store",
      },
    });
  } catch (error) {
    return Response.json({ error: errorMessage(error) }, { status: 502 });
  }
}
