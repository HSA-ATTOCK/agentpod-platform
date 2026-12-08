import "server-only";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";
import { audit } from "@/lib/platform/account";
import { AdminError, type AdminContext } from "@/lib/platform/admin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { videoEmbed } from "./video";

/**
 * What the public pages show from the database: the plans (Admin → Plans, the public and active
 * ones) and the home page's settings (Admin → Settings). Cached for a minute and refreshed as soon
 * as an admin saves, so the public pages stay fast and never wait on the database.
 */

export type PublicPlan = {
  key: string;
  name: string;
  description: string;
  priceLabel: string;
  features: string[];
  monthlyLimitUsd: number;
  taskCapUsd: number;
};

export async function publicPlans(): Promise<PublicPlan[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("public-plans");
  if (!isAdminConfigured()) return [];
  try {
    const { data, error } = await getSupabaseAdmin()
      .from("subscription_plans")
      .select("key, name, description, price_label, features, monthly_limit_usd, task_cap_usd, sort")
      .eq("is_public", true)
      .eq("active", true)
      .order("sort", { ascending: true })
      .limit(8);
    if (error) throw new Error(error.message);
    return (data ?? []).map((p) => ({
      key: p.key,
      name: p.name,
      description: p.description,
      priceLabel: p.price_label,
      features: p.features ?? [],
      monthlyLimitUsd: Number(p.monthly_limit_usd),
      taskCapUsd: Number(p.task_cap_usd),
    }));
  } catch (error) {
    console.error("[public] plans", error instanceof Error ? error.message : error);
    return [];
  }
}

export type LandingSettings = { requireApproval: boolean; demoVideoUrl: string | null };

export async function landingSettings(): Promise<LandingSettings> {
  "use cache";
  cacheLife("minutes");
  cacheTag("landing");
  if (!isAdminConfigured()) return { requireApproval: true, demoVideoUrl: null };
  try {
    // "*": the demo video column only exists once its migration has run
    const { data, error } = await getSupabaseAdmin().from("platform_settings").select("*").eq("id", 1).maybeSingle();
    if (error) throw new Error(error.message);
    const row = data as ({ require_approval?: boolean; demo_video_url?: string | null } & Record<string, unknown>) | null;
    return { requireApproval: row?.require_approval !== false, demoVideoUrl: row?.demo_video_url ?? null };
  } catch (error) {
    console.error("[public] settings", error instanceof Error ? error.message : error);
    return { requireApproval: true, demoVideoUrl: null };
  }
}

/** Admin → Settings → Home page. */
export async function saveLandingSettings(ctx: AdminContext, input: { demoVideoUrl: string | null }) {
  if (input.demoVideoUrl && !videoEmbed(input.demoVideoUrl)) {
    throw new AdminError("Use a YouTube, Vimeo or Loom link, or an https link to an .mp4 or .webm file.");
  }
  const { error } = await ctx.db.from("platform_settings").update({ demo_video_url: input.demoVideoUrl, updated_by: ctx.user.id, updated_at: new Date().toISOString() }).eq("id", 1);
  if (error) {
    throw new AdminError(/demo_video_url|schema cache/i.test(error.message) ? "Run supabase/migrations/20261211090000_websites_and_waitlist.sql first." : error.message);
  }
  revalidateTag("landing", "max");
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, action: "settings.landing", targetType: "platform", details: { demoVideoUrl: input.demoVideoUrl } });
}
