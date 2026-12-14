import "server-only";
import { allRows } from "@/lib/data/all-rows";
import { isMissingTable } from "@/lib/platform/db-updates";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { BillingError, stripeRequest, type StripeCall } from "./stripe";
import { nextUsageReport, usageChargeCents, usagePeriods } from "./usage-billing-core";

/**
 * Usage billing (pay as you go): every few minutes, each paying workspace on a plan with a margin
 * gets its AI use for the current billing period sent to Stripe's meter, so Stripe adds it to the
 * next invoice. Charge = (AI cost − what the plan includes) × (1 + margin), in whole cents; 1 unit
 * on the meter = 1 cent. Only the increase since the last report is sent, each step with a fixed
 * id, so a retry or a second server never charges twice.
 *
 * Needs STRIPE_SECRET_KEY, STRIPE_USAGE_PRICE_ID (a usage-based price of $0.01 a unit on a Stripe
 * meter) and that meter's event name in STRIPE_USAGE_EVENT (default baba_usage_cents).
 */

const BILLING_STATES = ["active", "trialing", "past_due"];

export type UsageBillingDeps = { stripe: StripeCall; env: Record<string, string | undefined> };
const realDeps: UsageBillingDeps = { stripe: stripeRequest, env: process.env };

export function usageBillingConfigured(env: Record<string, string | undefined> = process.env) {
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_USAGE_PRICE_ID);
}

type Db = ReturnType<typeof getSupabaseAdmin>;

/** The AI cost (cents, at list prices) of a workspace's tasks started in [start, end). */
async function costBetween(db: Db, workspaceId: string, start: string, end: string) {
  const rows = await allRows((from, to) =>
    db.from("tasks").select("cost_cents").eq("workspace_id", workspaceId).gte("started_at", start).lt("started_at", end).order("id").range(from, to),
  );
  return rows.reduce((sum, row) => sum + (Number(row.cost_cents) || 0), 0);
}

/** Sends one step to Stripe's meter and marks it sent. A failure leaves it pending, to be sent again (same id) next time. */
async function send(db: Db, deps: UsageBillingDeps, row: { id: string; identifier: string; from_cents: number; to_cents: number }, customer: string, timestamp: number) {
  const eventName = deps.env.STRIPE_USAGE_EVENT || "baba_usage_cents";
  try {
    await deps.stripe(
      "POST",
      "/billing/meter_events",
      { event_name: eventName, identifier: row.identifier, timestamp, payload: { stripe_customer_id: customer, value: String(row.to_cents - row.from_cents) } },
      row.identifier,
    );
  } catch (error) {
    // Stripe already has this step (sent before, the answer was lost): it counts once, so it's sent
    const already = error instanceof BillingError && error.status === 400 && /identifier|duplicate|already/i.test(error.message);
    if (!already) {
      await db.from("usage_reports").update({ error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }).eq("id", row.id);
      return false;
    }
  }
  await db.from("usage_reports").update({ status: "sent", sent_at: new Date().toISOString(), error: null }).eq("id", row.id);
  return true;
}

/** Adds the pay-as-you-go price to a subscription that doesn't have it yet (older subscriptions, plan switches). */
async function ensureUsageItem(db: Db, deps: UsageBillingDeps, billing: { workspace_id: string; stripe_subscription_id: string; usage_item_id: string | null }) {
  if (billing.usage_item_id) return true;
  try {
    const item = await deps.stripe<{ id: string }>(
      "POST",
      "/subscription_items",
      { subscription: billing.stripe_subscription_id, price: deps.env.STRIPE_USAGE_PRICE_ID, proration_behavior: "none" },
      `usage-item-${billing.stripe_subscription_id}`,
    );
    await db.from("workspace_billing").update({ usage_item_id: item.id, updated_at: new Date().toISOString() }).eq("workspace_id", billing.workspace_id);
    return true;
  } catch (error) {
    console.error("[usage billing] couldn't add the pay-as-you-go price to", billing.stripe_subscription_id, error instanceof Error ? error.message : error);
    return false;
  }
}

/** Sends every workspace's new usage to Stripe. Returns how many steps were sent. */
export async function runUsageBilling(now = new Date(), deps: UsageBillingDeps = realDeps) {
  if (!usageBillingConfigured(deps.env)) return { sent: 0, failed: 0 };
  const db = getSupabaseAdmin();
  const { data: billings, error } = await db
    .from("workspace_billing")
    .select("workspace_id, stripe_customer_id, stripe_subscription_id, status, plan_id, current_period_start, current_period_end, usage_item_id")
    .in("status", BILLING_STATES);
  if (error) throw new Error(`Couldn't read billing: ${error.message}`);
  let sent = 0;
  let failed = 0;
  for (const billing of billings ?? []) {
    if (!billing.plan_id || !billing.stripe_customer_id || !billing.stripe_subscription_id) continue;
    if (!billing.current_period_start || !billing.current_period_end) continue;
    const { data: plan } = await db.from("subscription_plans").select("usage_markup_percent, included_usage_usd").eq("id", billing.plan_id).maybeSingle();
    if (!plan || plan.usage_markup_percent === null || plan.usage_markup_percent === undefined) continue;
    if (!(await ensureUsageItem(db, deps, { workspace_id: billing.workspace_id, stripe_subscription_id: billing.stripe_subscription_id, usage_item_id: billing.usage_item_id }))) {
      failed++;
      continue;
    }

    const { data: latest, error: reportsError } = await db
      .from("usage_reports")
      .select("period_start, period_end")
      .eq("workspace_id", billing.workspace_id)
      .lt("period_start", billing.current_period_start)
      .order("period_start", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (reportsError) {
      if (isMissingTable(reportsError)) return { sent, failed };
      throw new Error(`Couldn't read usage reports: ${reportsError.message}`);
    }
    const periods = usagePeriods(
      { start: billing.current_period_start, end: billing.current_period_end },
      latest ? { start: latest.period_start, end: latest.period_end } : null,
      now,
    );
    for (const period of periods) {
      const { data: steps } = await db
        .from("usage_reports")
        .select("id, identifier, from_cents, to_cents, status")
        .eq("workspace_id", billing.workspace_id)
        .eq("period_start", period.start);
      // Steps that didn't reach Stripe last time go again first, with the same id
      for (const step of (steps ?? []).filter((s) => s.status === "pending")) {
        if (await send(db, deps, step, billing.stripe_customer_id, period.timestamp)) sent++;
        else failed++;
      }
      const reported = Math.max(0, ...(steps ?? []).map((s) => s.to_cents));
      const cost = await costBetween(db, billing.workspace_id, period.start, new Date(Math.min(Date.parse(period.end), now.getTime() + 1)).toISOString());
      const target = usageChargeCents({ costCents: cost, markupPercent: plan.usage_markup_percent, includedCents: Math.round(Number(plan.included_usage_usd ?? 0) * 100) });
      const next = nextUsageReport({ workspaceId: billing.workspace_id, periodStart: period.start, targetCents: target, reportedCents: reported });
      if (!next) continue;
      const { data: row, error: insertError } = await db
        .from("usage_reports")
        .insert({ workspace_id: billing.workspace_id, period_start: period.start, period_end: period.end, from_cents: next.fromCents, to_cents: next.toCents, identifier: next.identifier, status: "pending" })
        .select("id, identifier, from_cents, to_cents")
        .single();
      // Another server took this step already
      if (insertError || !row) continue;
      if (await send(db, deps, row, billing.stripe_customer_id, period.timestamp)) sent++;
      else failed++;
    }
  }
  return { sent, failed };
}

export type UsageSummary = {
  periodStart: string;
  periodEnd: string;
  costCents: number;
  includedCents: number;
  markupPercent: number;
  chargeCents: number;
  sentCents: number;
};

/** The Usage page's pay-as-you-go figures for the current billing period, or null when the plan has none. */
export async function usageSummary(workspaceId: string, now = new Date()): Promise<UsageSummary | null> {
  if (!usageBillingConfigured()) return null;
  const db = getSupabaseAdmin();
  const { data: billing } = await db
    .from("workspace_billing")
    .select("status, plan_id, current_period_start, current_period_end")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (!billing?.plan_id || !billing.status || !BILLING_STATES.includes(billing.status) || !billing.current_period_start || !billing.current_period_end) return null;
  const { data: plan } = await db.from("subscription_plans").select("usage_markup_percent, included_usage_usd").eq("id", billing.plan_id).maybeSingle();
  if (!plan || plan.usage_markup_percent === null || plan.usage_markup_percent === undefined) return null;
  const start = new Date(billing.current_period_start).toISOString();
  const [costCents, { data: steps }] = await Promise.all([
    costBetween(db, workspaceId, start, new Date(Math.min(Date.parse(billing.current_period_end), now.getTime() + 1)).toISOString()),
    db.from("usage_reports").select("to_cents, status").eq("workspace_id", workspaceId).eq("period_start", start),
  ]);
  const includedCents = Math.round(Number(plan.included_usage_usd ?? 0) * 100);
  return {
    periodStart: start,
    periodEnd: billing.current_period_end,
    costCents,
    includedCents,
    markupPercent: plan.usage_markup_percent,
    chargeCents: usageChargeCents({ costCents, markupPercent: plan.usage_markup_percent, includedCents }),
    sentCents: Math.max(0, ...(steps ?? []).filter((s) => s.status === "sent").map((s) => s.to_cents)),
  };
}
