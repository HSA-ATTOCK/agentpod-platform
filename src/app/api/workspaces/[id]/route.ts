import { BillingError, cancelSubscriptionsFor } from "@/lib/billing/stripe";
import { getAppContext } from "@/lib/data/context";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * DELETE /api/workspaces/[id] — the owner deletes a workspace (Settings → Workspace → Delete).
 * Runs on the server so the workspace's paid plan is cancelled with Stripe first; deleting it in
 * the browser alone left the subscription charging for a workspace that no longer existed.
 */
export async function DELETE(_request: Request, ctx: RouteContext<"/api/workspaces/[id]">) {
  const { id } = await ctx.params;
  const app = await getAppContext();
  if (!app) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const membership = app.workspaces.find((w) => w.id === id);
  if (membership?.role !== "owner") return Response.json({ error: "Only the workspace's owner can delete it." }, { status: 403 });

  try {
    if (isAdminConfigured()) await cancelSubscriptionsFor([id]);
  } catch (error) {
    const message = error instanceof BillingError ? error.message : "Couldn't cancel the workspace's paid plan, so nothing was deleted. Please try again.";
    return Response.json({ error: message }, { status: 502 });
  }
  // Row Level Security checks again that this person is the owner; the database removes everything inside
  const { data, error } = await app.supabase.from("workspaces").delete().eq("id", id).select("id");
  if (error || !data?.length) return Response.json({ error: "Couldn't delete the workspace. Only the owner can do this." }, { status: 403 });
  return Response.json({ ok: true });
}
