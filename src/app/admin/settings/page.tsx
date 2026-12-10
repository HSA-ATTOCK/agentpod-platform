import type { Metadata } from "next";
import { SettingsForm } from "@/components/admin/admin-controls";
import { AdminPage } from "@/components/admin/admin-page";
import { DemoVideoForm } from "@/components/admin/landing-controls";
import { parseExternalModels, providerConfigured } from "@/lib/ai/gateway";
import { requirePlatformAdmin } from "@/lib/platform/admin";
import { maintenanceVisitorsWaiting } from "@/lib/platform/maintenance";

export const metadata: Metadata = { title: "Platform settings" };

async function Content() {
  const ctx = await requirePlatformAdmin();
  const [{ data: s }, maintenanceWaiting] = await Promise.all([
    ctx.db.from("platform_settings").select("*").eq("id", 1).single(),
    maintenanceVisitorsWaiting().catch(() => 0),
  ]);
  if (!s) return <p className="text-sm text-danger">Platform settings are missing. Apply the database migrations.</p>;
  return (
    <div className="max-w-2xl space-y-6">
      <SettingsForm
        requireApproval={s.require_approval}
        maintenanceMode={s.maintenance_mode}
        maintenanceMessage={s.maintenance_message}
        maintenanceWaiting={maintenanceWaiting}
        announcement={s.announcement ?? ""}
        defaultMonthlyLimitUsd={Number(s.default_monthly_limit_usd)}
        defaultTaskCapUsd={Number(s.default_task_cap_usd)}
        externalModels={parseExternalModels(s.external_models)}
        providers={{ anthropic: providerConfigured("anthropic"), openai: providerConfigured("openai"), google: providerConfigured("google") }}
      />
      <DemoVideoForm initial={typeof s.demo_video_url === "string" ? s.demo_video_url : ""} available={"demo_video_url" in s} />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <AdminPage title="Platform settings" description="Global switches for the whole platform. Every change is recorded in the audit log.">
      <Content />
    </AdminPage>
  );
}
