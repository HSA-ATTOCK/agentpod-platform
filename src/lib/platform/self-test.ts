import "server-only";
import { randomBytes } from "node:crypto";
import { stripeReachable, isStripeConfigured } from "@/lib/billing/stripe";
import { isEmailConfigured, sendEmail } from "@/lib/email/mailer";
import { babaNoticeEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { audit } from "@/lib/platform/account";
import type { AdminContext } from "@/lib/platform/admin";
import { readTeamInstructions } from "@/lib/platform/admin-data";
import { DATABASE_UPDATES, missingDatabaseUpdates } from "@/lib/platform/db-updates";
import { pushConfigured, sendPush } from "@/lib/push/push";
import { chromiumPath } from "@/lib/site-import/render";
import { waitForPreviewRefresh } from "@/lib/sites/aws-preview";
import { checkLiveSite } from "@/lib/sites/live-check";
import { formTest, previewUrl, removeSiteFiles, storeSiteVersion } from "@/lib/sites/sites";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";
import { runSteps, selfTestSite, summarizeSelfTest, type SelfTestStep } from "./self-test-core";

/** Long enough for a CloudFront refresh (up to 90 s) and the browser check of the test website. */
const STEP_TIMEOUT_MS = 180_000;

let running = false;
export const selfTestRunning = () => running;

/**
 * Admin → System health → "Run self-test": real checks of what Baba depends on, each one green, red or
 * grey (not set up). It sends the admin a test email and phone notification, publishes a tiny website in
 * the admin's current workspace, opens it in the server's browser (sending one marked test message through
 * its form, deleted straight away), and deletes the website again. Nothing else is changed; payments and
 * connections are only read.
 */
export async function runSelfTest(ctx: AdminContext) {
  if (running) throw new Error("A self-test is already running. Wait for it to finish.");
  running = true;
  try {
    const results = await runSteps(steps(ctx), { timeoutMs: STEP_TIMEOUT_MS });
    const summary = summarizeSelfTest(results);
    await audit({
      actorId: ctx.user.id,
      actorEmail: ctx.user.email,
      action: "platform.self_test",
      details: { ok: summary.ok, failed: summary.failed, results: results.map((r) => ({ name: r.name, ok: r.ok, ms: r.ms })) },
    });
    return { results, summary };
  } finally {
    running = false;
  }
}

function steps(ctx: AdminContext): SelfTestStep[] {
  return [
    {
      name: "Database",
      run: async () => {
        const { error } = await ctx.db.from("platform_settings").select("id").eq("id", 1).single();
        if (error) return { ok: false, detail: `Couldn't read it: ${error.message}` };
        const missing = await missingDatabaseUpdates((table) => ctx.db.from(table as keyof Database["public"]["Tables"]).select("*").limit(0));
        return missing.length
          ? { ok: false, detail: `Database updates not run yet: ${missing.map((u) => u.file).join(", ")}. Run them in Supabase → SQL Editor, in this order.` }
          : { ok: true, detail: `Reads work and all ${DATABASE_UPDATES.length} database updates are in.` };
      },
    },
    {
      name: "Claude and the agents' instructions",
      run: async () => {
        const team = await readTeamInstructions();
        switch (team.state) {
          case "current":
            return { ok: true, detail: "Claude answers, and the agents have this version's instructions." };
          case "not-set-up":
            return { ok: false, detail: "Baba isn't set up on Claude yet: run npm run baba:setup." };
          case "unreadable":
            return { ok: false, detail: `Couldn't reach Claude: ${team.error}` };
          default:
            return { ok: false, detail: "Claude answers, but the agents have older instructions than this app: run npm run baba:setup." };
        }
      },
    },
    {
      name: "Email",
      run: async () => {
        if (!isEmailConfigured()) return { ok: null, detail: "Not set up (GMAIL_USER / GMAIL_APP_PASSWORD), so Baba sends no emails." };
        const sent = await sendEmail(
          babaNoticeEmail({ to: ctx.user.email, title: "Baba self-test: email works", message: "You ran the self-test in Admin → System health. Nothing to do.", url: `${serverOrigin()}/admin/health` }),
        );
        return sent ? { ok: true, detail: `Sent a test email to ${ctx.user.email}. Check it arrived (and isn't in spam).` } : { ok: false, detail: "Gmail refused the email. Check GMAIL_USER and GMAIL_APP_PASSWORD." };
      },
    },
    {
      name: "Phone notifications",
      run: async () => {
        if (!pushConfigured()) return { ok: null, detail: "Not set up (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY)." };
        const push = await sendPush([ctx.user.id], { title: "Baba self-test", body: "Phone notifications work.", url: "/admin/health", tag: "self-test" }, { ignoreQuietHours: true });
        if (!push.devices) return { ok: null, detail: "None of your devices has notifications on (Settings → Notifications), so there was nothing to send to." };
        return push.sent ? { ok: true, detail: `Sent to ${push.sent} of your ${push.devices} device(s).` } : { ok: false, detail: `Couldn't send to any of your ${push.devices} device(s).` };
      },
    },
    {
      name: "Payments (Stripe)",
      run: async () => {
        if (!isStripeConfigured()) return { ok: null, detail: "Not set up, so plans are given by an admin." };
        const { live } = await stripeReachable();
        return { ok: true, detail: `Stripe answers (${live ? "live" : "test"} mode). Nothing was charged or changed.` };
      },
    },
    {
      name: "Browser on the server",
      run: async () => {
        const path = chromiumPath();
        return path ? { ok: true, detail: "Installed: published websites are opened like a visitor." } : { ok: false, detail: "Not installed, so published websites aren't checked. Use the Docker image from the guide." };
      },
    },
    { name: "Publish a test website and open it", run: () => publishAndCheck(ctx) },
    {
      name: "Connections",
      run: async () => {
        const { data, error } = await ctx.db.from("integrations").select("provider, label, workspaces (name)").eq("status", "error").limit(50);
        if (error) return { ok: false, detail: `Couldn't read them: ${error.message}` };
        if (!data?.length) return { ok: true, detail: "No workspace has a connection that needs reconnecting." };
        const list = data.slice(0, 8).map((c) => `${c.provider}${c.label ? ` "${c.label}"` : ""} (${(c.workspaces as { name: string } | null)?.name ?? "?"})`);
        return { ok: false, detail: `${data.length} connection(s) stopped working and need reconnecting in Integrations: ${list.join(", ")}${data.length > 8 ? ", …" : ""}.` };
      },
    },
  ];
}

/** The whole publish path, as a person's website goes through it, then deleted again. */
async function publishAndCheck(ctx: AdminContext): Promise<{ ok: boolean; detail: string }> {
  const { data: site, error } = await ctx.db
    .from("sites")
    .insert({ workspace_id: ctx.workspace.id, name: "Baba self-test (deleted automatically)", slug: randomBytes(12).toString("hex"), created_by: ctx.user.id })
    .select("id, slug")
    .single();
  if (error || !site) return { ok: false, detail: `Couldn't create the test website: ${error?.message}` };
  try {
    const encoder = new TextEncoder();
    const files = selfTestSite().map((f) => ({ path: f.path, bytes: encoder.encode(f.html), type: "text/html; charset=utf-8" }));
    const { refreshId } = await storeSiteVersion(site, { workspaceId: ctx.workspace.id, userId: ctx.user.id, note: "Self-test" }, files);
    const check = await checkLiveSite(
      previewUrl(site.slug),
      files.map((f) => f.path),
      () => waitForPreviewRefresh(refreshId),
      formTest(site.slug),
    );
    const summary = check.text.split("\n")[0];
    if (!check.checked) return { ok: false, detail: `Published, but it couldn't be opened in a browser: ${summary}` };
    return { ok: check.ok && !check.broken, detail: check.ok ? `${summary} The test website was deleted again.` : check.text.slice(0, 600) };
  } finally {
    await removeTestSite(site);
  }
}

async function removeTestSite(site: { id: string; slug: string }) {
  try {
    await removeSiteFiles(site);
  } catch (error) {
    console.error("[self-test] couldn't remove the test website's files:", error instanceof Error ? error.message : error);
  }
  await getSupabaseAdmin().from("sites").delete().eq("id", site.id);
}
