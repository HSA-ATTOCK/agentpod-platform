import type { Metadata } from "next";
import { hasAccess } from "@/lib/integrations/google/access";
import { Suspense } from "react";
import { NativeIntegrations, type NativeService } from "@/components/integrations/native-integrations";
import { CloudflareIntegration } from "@/components/integrations/cloudflare-integration";
import { HostingerIntegration } from "@/components/integrations/hostinger-integration";
import { GitHubIntegration } from "@/components/integrations/github-integration";
import { githubSummary } from "@/lib/integrations/github";
import { HeyReachSection } from "@/components/integrations/heyreach-integration";
import { N8nSection } from "@/components/integrations/n8n-integration";
import { n8nSummary } from "@/lib/integrations/n8n";
import { IntegrationSearchProvider, SearchVisible } from "@/components/integrations/integration-search";
import { VercelIntegration } from "@/components/integrations/vercel-integration";
import { WhatsAppSection } from "@/components/integrations/whatsapp-integration";
import { IntegrationsView, type ApiKeyRow, type GoogleAccountRow } from "@/components/pages/integrations-view";
import { listOAuthAccounts, oauthAppId, oauthRedirectUri, PROVIDERS, type OAuthProvider } from "@/lib/integrations/oauth-apps";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { canManage, requireAppContext } from "@/lib/data/context";
import { googleClientFor, isGoogleConfigured, workspaceGoogleAppId } from "@/lib/integrations/google/oauth";
import { serverOrigin } from "@/lib/origin";
import { cloudflareSummary } from "@/lib/integrations/cloudflare";
import { hostingerSummary } from "@/lib/integrations/hostinger";
import { heyreachOrgSummary, heyreachSummary } from "@/lib/integrations/heyreach";
import { vercelSummary } from "@/lib/integrations/vercel";
import { whatsappSummary } from "@/lib/integrations/whatsapp";
import { isAdminConfigured } from "@/lib/supabase/admin";
import { SharedConnections } from "@/components/integrations/shared-connections";
import { sharingView } from "@/lib/integrations/sharing";

export const metadata: Metadata = { title: "Integrations" };

function one(value: string | string[] | undefined) {
  return typeof value === "string" ? value.slice(0, 300) : undefined;
}

async function PageContent({ searchParams }: PageProps<"/integrations">) {
  const [ctx, params] = await Promise.all([requireAppContext(), searchParams]);
  // Members can see what's connected (never the secrets: those are in a server-only table)
  const { data: rows } = await ctx.supabase
    .from("integrations")
    .select("id, provider, status, account_email, label, is_default, config, connected_by, created_at, scopes")
    .eq("workspace_id", ctx.workspace.id)
    .order("created_at", { ascending: true });

  const people = [...new Set((rows ?? []).map((r) => r.connected_by).filter(Boolean))] as string[];
  const { data: profiles } = people.length
    ? await ctx.supabase.from("profiles").select("id, full_name, email").in("id", people)
    : { data: [] };
  const nameOf = (id: string | null) => {
    const p = profiles?.find((x) => x.id === id);
    return p ? p.full_name || p.email : null;
  };

  const googleAccounts: GoogleAccountRow[] = (rows ?? [])
    .filter((r) => r.provider === "google")
    .sort((a, b) => Number(b.is_default) - Number(a.is_default))
    .map((r) => ({
      id: r.id,
      email: r.account_email ?? r.label,
      isDefault: r.is_default,
      status: r.status,
      connectedBy: nameOf(r.connected_by),
      createdAt: r.created_at,
      seo: hasAccess(r.scopes, "seo"),
      business: hasAccess(r.scopes, "business"),
    }));
  const apiKeys: ApiKeyRow[] = (rows ?? [])
    .filter((r) => r.provider === "api_key")
    .map((r) => ({
      id: r.id,
      name: r.label,
      host: (r.config as { host?: string } | null)?.host ?? "",
      connectedBy: nameOf(r.connected_by),
      createdAt: r.created_at,
    }));

  const admin = isAdminConfigured();
  const [ownAppId, client] = admin
    ? await Promise.all([workspaceGoogleAppId(ctx.workspace.id), googleClientFor(ctx.workspace.id)])
    : [null, null];

  const WHAT: Record<OAuthProvider, string> = {
    slack: "Read channels; post messages with your approval",
    hubspot: "Search contacts and deals; create or update with approval",
    microsoft: "Outlook mail and calendar; sending needs approval",
    quickbooks: "Read reports, invoices and customers (read-only)",
    xero: "Read reports, invoices and contacts (read-only)",
    shopify: "Read orders, products, customers and stock (read-only)",
    meta: "Post on your Facebook Pages and Instagram; each post needs approval",
    linkedin: "Post as you (or your company pages); each post needs approval",
  };
  const native: NativeService[] = admin
    ? await Promise.all(
        (Object.keys(PROVIDERS) as OAuthProvider[]).map(async (key) => ({
          key,
          name: PROVIDERS[key].name,
          what: WHAT[key],
          appClientId: await oauthAppId(ctx.workspace.id, key),
          accounts: await listOAuthAccounts(ctx.workspace.id, key),
          redirectUri: oauthRedirectUri(serverOrigin(), key),
          consoleUrl: PROVIDERS[key].setup.consoleUrl,
          steps: PROVIDERS[key].setup.steps,
        })),
      )
    : (Object.keys(PROVIDERS) as OAuthProvider[]).map((key) => ({
        key,
        name: PROVIDERS[key].name,
        what: WHAT[key],
        appClientId: null,
        accounts: [],
        redirectUri: oauthRedirectUri(serverOrigin(), key),
        consoleUrl: PROVIDERS[key].setup.consoleUrl,
        steps: PROVIDERS[key].setup.steps,
      }));

  // The webhook details are for the people who can set it up in Meta
  const whatsapp = admin ? await whatsappSummary(ctx.workspace.id) : null;
  const whatsappShown = whatsapp && !canManage(ctx.workspace.role) ? { ...whatsapp, webhookUrl: "", verifyToken: "" } : whatsapp;

  // Sharing connections with other workspaces (invites for you show at the top)
  const sharing = admin
    ? await sharingView({ workspaceId: ctx.workspace.id, workspaceName: ctx.workspace.name, userId: ctx.user.id, userEmail: ctx.user.email, role: ctx.workspace.role }).catch((e: unknown) => {
        console.error("[integrations] shared connections", e instanceof Error ? e.message : e);
        return null;
      })
    : null;
  const shared = sharing && <SharedConnections view={sharing} canManage={canManage(ctx.workspace.role)} currentWorkspaceId={ctx.workspace.id} />;
  const invitesFirst = Boolean(sharing?.invites.length);

  return (
    // One search box filters every section on the page
    <IntegrationSearchProvider>
      <div className="space-y-10">
        {invitesFirst && shared}
        <IntegrationsView
          googleAccounts={googleAccounts}
          apiKeys={apiKeys}
          googleConfigured={Boolean(client)}
          googleApp={{ clientId: ownAppId, platformAvailable: isGoogleConfigured(), redirectUri: `${serverOrigin()}/api/integrations/google/callback` }}
          keysAvailable={isAdminConfigured()}
          canManage={canManage(ctx.workspace.role)}
          flash={{ connected: one(params.connected), account: one(params.account), error: one(params.error) }}
        />
        <NativeIntegrations services={native} canManage={canManage(ctx.workspace.role)} available={admin} />
        <SearchVisible id="whatsapp">
          <WhatsAppSection connection={whatsappShown} canManage={canManage(ctx.workspace.role)} available={admin} />
        </SearchVisible>
        <N8nSection
          connection={admin ? await n8nSummary(ctx.workspace.id) : null}
          canManage={canManage(ctx.workspace.role)}
          available={admin}
          connected={[...new Set((rows ?? []).filter((r) => r.status === "connected").map((r) => r.provider))]}
        />
        <HeyReachSection connection={admin ? await heyreachSummary(ctx.workspace.id) : null} org={admin ? await heyreachOrgSummary(ctx.workspace.id) : null} canManage={canManage(ctx.workspace.role)} available={admin} />
        <GitHubIntegration connection={admin ? await githubSummary(ctx.workspace.id) : null} canManage={canManage(ctx.workspace.role)} available={admin} />
        <VercelIntegration connection={admin ? await vercelSummary(ctx.workspace.id) : null} canManage={canManage(ctx.workspace.role)} available={admin}>
          <SearchVisible id="hostinger">
            <HostingerIntegration connection={admin ? await hostingerSummary(ctx.workspace.id) : null} canManage={canManage(ctx.workspace.role)} available={admin} />
          </SearchVisible>
          <SearchVisible id="cloudflare">
            <CloudflareIntegration connection={admin ? await cloudflareSummary(ctx.workspace.id) : null} canManage={canManage(ctx.workspace.role)} available={admin} />
          </SearchVisible>
        </VercelIntegration>
        {!invitesFirst && shared}
      </div>
    </IntegrationSearchProvider>
  );
}

/** Shows a placeholder straight away while this page's data loads. */
export default function Page(props: PageProps<"/integrations">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PageContent {...props} />
    </Suspense>
  );
}
