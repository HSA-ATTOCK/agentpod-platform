import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { audit } from "@/lib/platform/account";
import { allRows } from "@/lib/data/all-rows";
import { rateLimitedShared, tooManyRequests } from "@/lib/rate-limit";

/**
 * GET /api/account/export — downloads your data as JSON (PRD §18.3, GDPR-style export):
 * your profile, and everything you can see in the current workspace. Secrets (keys, tokens,
 * database passwords, webhook tokens) are never included. Owners/admins get the full workspace.
 */
export async function GET() {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  // A full export reads everything in the workspace: a few per person is plenty
  const wait = await rateLimitedShared(`export:${ctx.user.id}`, 3, 10 * 60_000);
  if (wait) return tooManyRequests(wait);
  const ws = ctx.workspace.id;
  const db = ctx.supabase;
  // Every row, not just the first 1,000 (Supabase's limit per request): lists are read a page at a time
  const all = <T,>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) => allRows(page, 200_000);
  let lists;
  try {
    lists = await Promise.all([
      all((f, t) => db.from("workspace_members").select("user_id, role, created_at").eq("workspace_id", ws).order("user_id").range(f, t)),
      all((f, t) => db.from("conversations").select("id, title, cost_cents, created_by, created_at, updated_at").eq("workspace_id", ws).order("id").range(f, t)),
      all((f, t) => db.from("conversation_items").select("conversation_id, type, data, created_at").eq("workspace_id", ws).order("conversation_id").order("position").order("id").range(f, t)),
      all((f, t) => db.from("tasks").select("id, conversation_id, workflow_id, request, status, cost_cents, agents, error, started_at, finished_at").eq("workspace_id", ws).order("id").range(f, t)),
      all((f, t) => db.from("workflows").select("id, name, instruction, frequency, day_of_week, time_of_day, cap_usd, enabled, created_at").eq("workspace_id", ws).order("id").range(f, t)),
      all((f, t) => db.from("files").select("id, name, kind, size_bytes, conversation_id, created_at").eq("workspace_id", ws).order("id").range(f, t)),
      all((f, t) => db.from("memory_entries").select("category, content, source, created_at").eq("workspace_id", ws).order("id").range(f, t)),
      all((f, t) => db.from("knowledge_documents").select("id, title, file_name, created_at").eq("workspace_id", ws).order("id").range(f, t)),
      all((f, t) => db.from("knowledge_chunks").select("document_id, position, content").eq("workspace_id", ws).order("document_id").order("position").order("id").range(f, t)),
      all((f, t) => db.from("sites").select("id, name, status, current_version, created_at").eq("workspace_id", ws).order("id").range(f, t)),
      all((f, t) => db.from("integrations").select("provider, label, account_email, status, created_at").eq("workspace_id", ws).order("id").range(f, t)),
    ]);
  } catch (error) {
    console.error("[account/export]", error);
    return Response.json({ error: "Couldn't read all of your data. Please try again." }, { status: 500 });
  }
  const [members, conversations, items, tasks, workflows, files, memory, documents, chunks, sites, integrations] = lists;
  const [profile, workspace, prefs] = await Promise.all([
    db.from("profiles").select("*").eq("id", ctx.user.id).maybeSingle(),
    db.from("workspaces").select("id, name, slug, industry, company_size, timezone, task_cap_usd, monthly_limit_usd, business_context, created_at").eq("id", ws).maybeSingle(),
    db.from("notification_preferences").select("prefs").eq("user_id", ctx.user.id).eq("workspace_id", ws).maybeSingle(),
  ]);
  // Grouped once (not filtered per conversation / document, which is slow for big workspaces)
  const messagesBy = new Map<string, { type: string; data: unknown; created_at: string }[]>();
  for (const { conversation_id, type, data, created_at } of items) {
    const list = messagesBy.get(conversation_id) ?? [];
    list.push({ type, data, created_at });
    messagesBy.set(conversation_id, list);
  }
  const textBy = new Map<string, string[]>();
  for (const c of chunks) {
    const list = textBy.get(c.document_id) ?? [];
    list.push(c.content);
    textBy.set(c.document_id, list);
  }

  const data = {
    exported_at: new Date().toISOString(),
    note: "Your Baba data. Secrets such as API keys, tokens and passwords are never exported. Generated files can be downloaded from Projects.",
    profile: profile.data,
    workspace: workspace.data,
    your_role: ctx.workspace.role,
    members,
    conversations: conversations.map((c) => ({ ...c, messages: messagesBy.get(c.id) ?? [] })),
    tasks,
    workflows,
    files,
    memory,
    knowledge: documents.map((d) => ({ ...d, text: (textBy.get(d.id) ?? []).join("\n\n") })),
    websites: sites,
    connections: integrations,
    notification_preferences: prefs.data?.prefs ?? null,
  };
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ws, action: "account.data_exported", targetType: "workspace", targetId: ws });
  const name = `baba-export-${(workspace.data?.slug ?? "workspace").slice(0, 40)}-${new Date().toISOString().slice(0, 10)}.json`;
  return new Response(JSON.stringify(data, null, 2), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
  });
}
