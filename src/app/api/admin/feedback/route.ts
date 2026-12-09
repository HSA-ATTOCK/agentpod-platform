import {
  deleteFeedback,
  deleteLesson,
  learnFromFeedback,
  LessonError,
  reopenFeedback,
  resolveFeedback,
  setLessonEnabled,
  suggestLesson,
  unlearnFeedback,
} from "@/lib/feedback/feedback";
import { adminGate } from "@/lib/platform/admin";

type Body = { id?: unknown; action?: unknown; note?: unknown; notify?: unknown; lesson?: unknown; scope?: unknown; category?: unknown; enabled?: unknown };

/**
 * POST /api/admin/feedback — Admin → Feedback. Platform administrators only.
 * Body: { id, action, … }
 * - "resolve" marks it dealt with; `note` says what was done and `notify` tells the person.
 * - "reopen", "delete".
 * - "suggest": Claude suggests a lesson from it → { suggestion: { lesson, scope, category } }.
 * - "learn": { lesson, scope: "workspace" | "everyone", category?, notify } teaches Baba the lesson.
 * - "unlearn": takes the lesson back.
 * - "lesson_enable" ({ enabled }) and "lesson_delete" ({ scope }): `id` is then the lesson's id.
 */
export async function POST(request: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const body = (await request.json().catch(() => ({}))) as Body;
  const id = typeof body.id === "string" ? body.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "Which feedback?" }, { status: 400 });
  const ctx = gate.ctx;
  try {
    switch (body.action) {
      case "resolve":
        await resolveFeedback(ctx, id, typeof body.note === "string" ? body.note : "", body.notify === true);
        break;
      case "reopen":
        await reopenFeedback(ctx, id);
        break;
      case "delete":
        await deleteFeedback(ctx, id);
        break;
      case "suggest":
        return Response.json({ suggestion: await suggestLesson(ctx, id) });
      case "learn":
        return Response.json(await learnFromFeedback(ctx, { id, lesson: body.lesson, scope: body.scope, category: body.category, notify: body.notify === true }));
      case "unlearn":
        await unlearnFeedback(ctx, id);
        break;
      case "lesson_enable":
        await setLessonEnabled(ctx, id, body.enabled === true);
        break;
      case "lesson_delete":
        await deleteLesson(ctx, id, body.scope === "everyone" ? "everyone" : "workspace");
        break;
      default:
        return Response.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof LessonError) return Response.json({ error: error.message }, { status: 400 });
    console.error("[admin/feedback]", body.action, error instanceof Error ? error.message : error);
    const failed = body.action === "suggest" ? "Claude couldn't suggest a lesson just now. Try again, or write one yourself." : "Couldn't save that. Please try again.";
    return Response.json({ error: failed }, { status: 500 });
  }
  return Response.json({ ok: true });
}
