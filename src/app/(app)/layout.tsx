import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { AppMobileHeader } from "@/components/layout/app-mobile-header";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { AppTabBar } from "@/components/layout/app-tab-bar";
import { AppTopbar } from "@/components/layout/app-topbar";
import { DeviceCacheGuard } from "@/components/layout/device-cache-guard";
import { InstallBanner } from "@/components/layout/install-banner";
import { PasskeyPrompt } from "@/components/layout/passkey-prompt";
import { PwaClient } from "@/components/layout/pwa-client";
import { SupportBanner } from "@/components/layout/support-banner";
import { UsageTracker } from "@/components/layout/usage-tracker";
import { Spinner } from "@/components/ui/spinner";
import { requireAppContext } from "@/lib/data/context";
import { listMyInvites } from "@/lib/data/pages";
import { getPlatformSettings } from "@/lib/platform/account";
import { mySupportAccess } from "@/lib/platform/support-access";

// Signed-in pages are private: never in search results
export const metadata: Metadata = { robots: { index: false, follow: false } };

/** Shared frame for every logged-in page. Only signed-in people get past requireAppContext. */
async function AppFrame({ children }: { children: ReactNode }) {
  const ctx = await requireAppContext();
  const { workspace, workspaces } = ctx;
  const user = { ...ctx.user, isPlatformAdmin: ctx.isPlatformAdmin };
  const settings = await getPlatformSettings(ctx.supabase);
  // Invites to other workspaces (already leaves out the ones this user is in)
  const invites = await listMyInvites(ctx);
  // A platform admin inside a customer's workspace as Baba support (only admins can have that)
  const support = ctx.isPlatformAdmin ? await mySupportAccess(ctx.user.id, workspace.id).catch(() => null) : null;
  const current = { id: workspace.id, name: workspace.name, role: workspace.role, logoUrl: workspace.logoUrl };
  return (
    // While a full-screen page shows (Ask Baba, see FillScreen) the frame is exactly the screen's height, whatever banners show above it
    <div className="flex min-h-screen flex-1 flex-col [html[data-fill-screen]_&]:h-dvh [html[data-fill-screen]_&]:flex-none [html[data-fill-screen]_&]:min-h-0 [html[data-fill-screen]_&]:overflow-hidden">
      <AppSidebar workspace={current} workspaces={workspaces} invites={invites} user={user} />
      <AppMobileHeader workspace={current} workspaces={workspaces} invites={invites} user={user} />
      <InstallBanner />
      <PwaClient />
      <UsageTracker />
      <DeviceCacheGuard userId={ctx.user.id} />

      <div className="flex min-h-0 flex-1 flex-col lg:pl-64">
        <AppTopbar workspaceId={workspace.id} />
        <PasskeyPrompt />
        {settings?.announcement && (
          <div role="status" className="border-b border-info/30 bg-info/10 px-4 py-2 text-center text-sm text-foreground">
            {settings.announcement}
          </div>
        )}
        {support && <SupportBanner workspaceId={workspace.id} workspaceName={workspace.name} expiresAt={support.expiresAt} />}
        {settings?.maintenanceMode && ctx.isPlatformAdmin && (
          <div role="status" className="border-b border-warning/30 bg-warning/10 px-4 py-2 text-center text-sm text-warning">
            Maintenance mode is on: only platform administrators can use Baba right now.
          </div>
        )}
        {/* Each page group renders its own <main> (padded pages vs. full-height chat) */}
        {children}
      </div>

      <AppTabBar />
    </div>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen flex-1 items-center justify-center" aria-busy="true">
          <Spinner />
        </div>
      }
    >
      <AppFrame>{children}</AppFrame>
    </Suspense>
  );
}
