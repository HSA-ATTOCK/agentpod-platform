import { BillingError, cancelSubscriptionsFor } from "@/lib/billing/stripe";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";

/**
 * POST /api/account/delete — the signed-in person deletes their own account (Profile → Delete).
 * The workspaces only they use go with it (the database function delete_my_account), so their
 * paid plans are cancelled with Stripe first. The database still checks everything else
 * (two-step verification, workspaces others use need a new owner first).
 */
export async function POST() {
  const app = await getAppContext();
  if (!app) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(app);
  if (down) return down;

  if (isAdminConfigured()) {
    // The same workspaces delete_my_account removes: ones where this person is the only member
    const db = getSupabaseAdmin();
    const mine = app.workspaces.map((w) => w.id);
    const { data: others, error } = await db.from("workspace_members").select("workspace_id").in("workspace_id", mine).neq("user_id", app.user.id);
    if (error) return Response.json({ error: "Couldn't delete your account. Please try again." }, { status: 500 });
    const shared = new Set((others ?? []).map((m) => m.workspace_id));
    try {
      await cancelSubscriptionsFor(mine.filter((id) => !shared.has(id)));
    } catch (cancelError) {
      const message = cancelError instanceof BillingError ? cancelError.message : "Couldn't cancel your paid plan, so nothing was deleted. Please try again.";
      return Response.json({ error: message }, { status: 502 });
    }
  }

  const { error } = await app.supabase.rpc("delete_my_account");
  if (error) {
    return Response.json(
      {
        error: /transfer ownership/i.test(error.message)
          ? `${error.message.replace(/^.*?(transfer)/i, "Transfer")}. Do it in Settings → Team.`
          : "Couldn't delete your account. Please try again.",
      },
      { status: 400 },
    );
  }
  return Response.json({ ok: true });
}
