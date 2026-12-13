import { after } from "next/server";
import { routes } from "@/config/routes";
import { sendEmail } from "@/lib/email/mailer";
import { formSubmissionEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { cloudflareOriginsForSite } from "@/lib/integrations/cloudflare";
import { forwardFormToN8n } from "@/lib/integrations/n8n-form-forward";
import { vercelOriginsForSite } from "@/lib/integrations/vercel";
import { notifyInApp } from "@/lib/platform/account";
import { bodyTooLarge, clientIp, rateLimitedShared } from "@/lib/rate-limit";
import { cleanFormFields, safeNextPage } from "@/lib/sites/forms";
import { SITE_CHECK_HEADER, verifySiteCheckToken } from "@/lib/sites/site-check-token";
import { previewUrl } from "@/lib/sites/sites";
import { formatSubmission, newReference, sameSubmission, submissionText, submissionTitle } from "@/lib/sites/submission-format";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";

/**
 * POST /api/forms/<slug> — receives a form on a website Baba built (preview or live).
 * Stores the submission for the site's workspace and tells its owners and admins.
 * Spam protection: a hidden "_gotcha" field must stay empty, and a rate limit per sender and site.
 * Controls: _form (form name), _next (page to show afterwards).
 * When the site is linked to an n8n workflow (site_n8n_forms), a copy goes there after the visitor has their answer.
 * Each submission gets a short reference (e.g. K7Q2MX) the visitor can quote; it goes to the _next page as ?ref=.
 * The same form sent again within 10 minutes (a double tap, a resend) isn't saved twice: it gets the first one's reference.
 * Baba's own link check sends a test message with a signed header (site-check-token.ts): it's saved and
 * deleted straight away (to prove saving works), skips the rate limits, and nobody is told about it.
 */
function thanks(message: string, status = 200) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Thank you</title></head>
<body style="font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px;text-align:center"><p>${message}</p></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!/^[a-z0-9]{16,40}$/.test(slug) || !isAdminConfigured()) return thanks("This form isn't available.", 404);
  if (bodyTooLarge(request, 64_000)) return thanks("That message is too large.", 413);
  const siteCheck = verifySiteCheckToken(slug, request.headers.get(SITE_CHECK_HEADER));
  const ip = clientIp(request);
  if (!siteCheck && ((await rateLimitedShared(`form:${slug}:${ip}`, 5, 10 * 60_000)) || (await rateLimitedShared(`form:${slug}`, 200, 60 * 60_000)))) {
    return thanks("Too many messages were sent. Please try again later.", 429);
  }

  let entries: [string, unknown][] = [];
  const type = request.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/json")) {
      entries = Object.entries((await request.json()) as Record<string, unknown>);
    } else {
      entries = [...(await request.formData()).entries()];
    }
  } catch {
    return thanks("That didn't work. Please try again.", 400);
  }
  const { data, controls } = cleanFormFields(entries);
  // Form name: short and plain (it appears in notifications)
  const formName = (controls._form ?? "").replace(/[^\w -]/g, "").trim().slice(0, 40) || "form";
  const db = getSupabaseAdmin();
  const { data: site } = await db.from("sites").select("id, workspace_id, name, status, production_url, custom_domain, domain_status").eq("slug", slug).maybeSingle();
  if (!site || site.status === "disabled") return thanks("This form isn't available.", 404);

  const nextPage = safeNextPage(controls._next);
  // Send the visitor back to the address they came from: the live site, its own domain, or the preview
  const origin = request.headers.get("origin") ?? "";
  const ownDomain = site.custom_domain && site.domain_status === "live" ? `https://${site.custom_domain}` : null;
  // A site put on the workspace's Vercel or Cloudflare account: its address or own domain there, as saved when it was deployed
  const onVercel = async () =>
    Boolean(origin) &&
    ((await vercelOriginsForSite(site.workspace_id, site.id)).includes(origin) || (await cloudflareOriginsForSite(site.workspace_id, site.id)).includes(origin));
  const back =
    ownDomain && origin === ownDomain
      ? ownDomain
      : site.production_url && origin && site.production_url.startsWith(origin)
        ? site.production_url
        : (await onVercel())
          ? origin
          : previewUrl(slug);
  const done = (reference?: string) => {
    if (nextPage) return Response.redirect(`${back}/${nextPage}${reference ? `?ref=${reference}` : ""}`, 303);
    return thanks(`Thank you! Your message was sent.${reference ? ` Your reference is <strong>${reference}</strong>.` : ""}`);
  };

  // Bots fill every field, including the hidden one: pretend it worked
  if (controls._gotcha || Object.keys(data).length === 0) return done();

  // Baba's link check: save it the normal way (that's what's being tested), then remove it at once
  if (siteCheck) {
    const reference = newReference();
    const { data: saved, error: testError } = await db
      .from("site_form_submissions")
      .insert({ site_id: site.id, workspace_id: site.workspace_id, form_name: formName, data: { ...data, _ref: reference, _site_check: "1" } as unknown as Json, page: null })
      .select("id")
      .single();
    if (testError || !saved) {
      console.error("[forms] couldn't save the link check's test message:", testError?.message);
      return thanks("Sorry, your message couldn't be sent. Please try again in a moment.", 500);
    }
    await db.from("site_form_submissions").delete().eq("id", saved.id);
    return done(reference);
  }

  // Caps that don't depend on the sender's IP: per workspace per day
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const { count: today } = await db.from("site_form_submissions").select("id", { count: "exact", head: true }).eq("workspace_id", site.workspace_id).gte("created_at", dayAgo);
  if ((today ?? 0) >= 1000) return thanks("This form is receiving too many messages right now. Please try again tomorrow.", 429);
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const { count: lastHour } = await db.from("site_form_submissions").select("id", { count: "exact", head: true }).eq("site_id", site.id).gte("created_at", hourAgo);

  // Sent twice (double tap, back and send again): keep the first one
  const tenMinutesAgo = new Date(Date.now() - 600_000).toISOString();
  const { data: recent } = await db
    .from("site_form_submissions")
    .select("data")
    .eq("site_id", site.id)
    .eq("form_name", formName)
    .gte("created_at", tenMinutesAgo)
    .order("created_at", { ascending: false })
    .limit(20);
  const earlier = (recent ?? []).map((r) => r.data as Record<string, string>).find((d) => sameSubmission(d, data));
  if (earlier) return done(earlier._ref || undefined);

  const reference = newReference();
  const page = request.headers.get("referer")?.slice(0, 300) ?? null;
  const { error: saveError } = await db.from("site_form_submissions").insert({
    site_id: site.id,
    workspace_id: site.workspace_id,
    form_name: formName,
    data: { ...data, _ref: reference } as unknown as Json,
    page,
  });
  if (saveError) {
    console.error("[forms] couldn't save a submission:", saveError.message);
    return thanks("Sorry, your message couldn't be sent. Please try again in a moment.", 500);
  }
  // A copy for the workspace's n8n, if this site is linked to a workflow (never slows the visitor down)
  after(() =>
    forwardFormToN8n({ siteId: site.id, workspaceId: site.workspace_id, siteName: site.name, formName, reference, page, data }).catch((e) =>
      console.error("[forms] sending to n8n failed:", e instanceof Error ? e.message : e),
    ),
  );

  // Tell the workspace's owners and admins
  // Readable: the person's details first, order items one per line, totals last
  const rows = formatSubmission(data);
  const summary = submissionText(rows);
  const { data: managers } = await db.from("workspace_members").select("user_id").eq("workspace_id", site.workspace_id).in("role", ["owner", "admin"]);
  const ids = (managers ?? []).map((m) => m.user_id);
  const title = submissionTitle(formName, site.name, reference);
  await notifyInApp(ids.map((userId) => ({ userId, workspaceId: site.workspace_id, kind: "info" as const, title, body: summary, link: `${routes.sites}/${site.id}` })));
  // Email at most 20 messages per site per hour (the rest are still saved and in the bell menu)
  if ((lastHour ?? 0) >= 20) return done(reference);
  const { data: people } = ids.length ? await db.from("profiles").select("email").in("id", ids) : { data: [] };
  await Promise.all((people ?? []).map((p) => sendEmail(formSubmissionEmail({ to: p.email, title, rows, text: summary, url: `${serverOrigin()}${routes.sites}/${site.id}` }))));
  return done(reference);
}
