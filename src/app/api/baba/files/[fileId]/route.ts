import type { NextRequest } from "next/server";
import { babaGate, loadConversation, notFound } from "@/lib/baba/conversations";
import { INLINE_IMAGE_TYPES } from "@/lib/baba/client";
import { fileUnavailableReason } from "@/lib/baba/files";
import { errorMessage, getClaude, listSessionFiles } from "@/lib/baba/server";
import { sessionCarry } from "@/lib/baba/model-switch";

/**
 * GET /api/baba/files/[fileId]?conversation=<id>
 * Downloads a file Baba created. Only files from a conversation the user can see are served.
 * ?check=1 only says whether it can be downloaded ({ ok, reason }), so the app can explain
 * instead of starting a download that fails. ?inline=1 shows a picture in the chat; ?text=1 gives
 * an svg or html file as plain text for a "pick one" card.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/baba/files/[fileId]">) {
  const gate = await babaGate({ write: false });
  if (!gate.ok) return gate.response;

  const { fileId } = await ctx.params;
  const params = request.nextUrl.searchParams;
  const check = params.get("check") === "1";
  const conversation = await loadConversation(gate.ctx, params.get("conversation"));
  if (!conversation?.claude_session_id) {
    return check ? Response.json({ ok: false, reason: "This file's chat no longer exists." }) : notFound();
  }

  try {
    const claude = getClaude();
    let file = (await listSessionFiles(conversation.claude_session_id)).find((f) => f.id === fileId);
    // A chat that changed model carries on in a new session: its earlier files are in the earlier ones
    if (!file) {
      for (const earlier of (await sessionCarry(conversation.claude_session_id)).earlierSessions.reverse()) {
        file = (await listSessionFiles(earlier).catch(() => [])).find((f) => f.id === fileId);
        if (file) break;
      }
    }
    const reason = fileUnavailableReason(file);
    if (check) return Response.json(reason ? { ok: false, reason } : { ok: true });
    const inline = params.get("inline") === "1";
    if (!file || reason) {
      // A picture in the chat just doesn't show; a link opened in a tab explains why
      if (inline || params.get("text") === "1") return new Response(null, { status: 404 });
      return unavailablePage(reason ?? "This file wasn't found.");
    }

    const download = await claude.beta.files.download(fileId);
    // ?text=1: an svg or html version shown on a "pick one" card. Sent as plain text (never run
    // here); the chat draws it in a locked-down frame or as a picture.
    if (params.get("text") === "1") {
      if (!TEXT_TYPES.has(file.filename.split(".").pop()?.toLowerCase() ?? "")) return new Response(null, { status: 415 });
      const text = await download.text();
      if (text.length > MAX_TEXT) return new Response(null, { status: 413 });
      return new Response(text, {
        headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=3600", "Content-Security-Policy": "default-src 'none'" },
      });
    }
    const safeName = file.filename.replace(/[^\w.\- ]+/g, "_");
    // Only plain image types are shown inline, with the type set from the name, never sniffed
    const imageType = INLINE_IMAGE_TYPES[file.filename.split(".").pop()?.toLowerCase() ?? ""];
    const showInline = inline && Boolean(imageType);
    return new Response(download.body, {
      headers: {
        "Content-Type": showInline ? imageType : (download.headers.get("content-type") ?? "application/octet-stream"),
        "Content-Disposition": `${showInline ? "inline" : "attachment"}; filename="${safeName}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": showInline ? "private, max-age=3600" : "no-store",
      },
    });
  } catch (error) {
    console.error("[baba/files]", error);
    if (check) return Response.json({ ok: false, reason: "Baba couldn't fetch this file just now. Try again in a minute." });
    if (params.get("inline") === "1" || params.get("text") === "1") return new Response(null, { status: 502 });
    return unavailablePage(`Baba couldn't fetch this file just now (${errorMessage(error).slice(0, 200)}). Try again in a minute.`, 502);
  }
}

/** Files a "pick one" card reads as text, and how big they may be. */
const TEXT_TYPES = new Set(["svg", "html", "htm"]);
const MAX_TEXT = 2_000_000;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A short, readable page instead of raw error text when a file link is opened in a tab. */
function unavailablePage(reason: string, status = 404) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>File not available · Baba</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0c;color:#f4f4f5;font:15px/1.5 system-ui,sans-serif;padding:16px}main{max-width:460px}h1{font-size:18px;margin:0 0 8px}p{color:#a1a1aa;margin:0 0 16px}a{color:#a3e635}</style></head>
<body><main><h1>This file can't be opened</h1><p>${escapeHtml(reason)}</p><p><a href="/ask">Go back to Baba</a></p></main></body></html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" },
  });
}
