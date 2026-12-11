import { Clock, ShieldAlert, Wrench } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { after, connection } from "next/server";
import { Suspense } from "react";
import { AuthSplitLayout } from "@/components/auth/auth-split-layout";
import { ButtonLink } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { routes } from "@/config/routes";
import { getAppContext, mfaPending } from "@/lib/data/context";
import { getAccount, getPlatformSettings } from "@/lib/platform/account";
import { noteMaintenanceVisitor } from "@/lib/platform/maintenance";
import { notifyAdminsOfRegistration } from "@/lib/platform/registrations";
import { notifyAdminsOfWorkspaceRequest } from "@/lib/platform/workspace-requests";
import { getSupabaseServer } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Account status" };

const COPY = {
  pending_approval: {
    title: "Your account is waiting for approval",
    text: "Thanks for signing up. Every new Baba account is reviewed by our team before it can be used. You'll get an email as soon as yours is approved — usually within one working day.",
  },
  rejected: {
    title: "Your registration wasn't approved",
    text: "We weren't able to approve this account. If you think this is a mistake, please contact us.",
  },
  suspended: {
    title: "Your account is suspended",
    text: "This account has been suspended, so the workspace isn't available. Please contact us if you have questions.",
  },
  deactivated: {
    title: "Your account is deactivated",
    text: "This account is no longer active. Contact us if you'd like it reactivated.",
  },
} as const;

const NO_WORKSPACE = {
  title: "Your workspace is waiting for approval",
  text: "You're not part of a workspace right now. We've asked Baba's administrator to set one up for you, and you'll get an email when it's ready. If a team invites you to their workspace, you'll join it the next time you open Baba.",
};

const PROBLEM = {
  title: "We couldn't open your workspace",
  text: "Your account is fine, but your workspace didn't load. Try again in a moment. If it keeps happening, sign out and back in, or contact us.",
};

async function Status() {
  await connection();
  const supabase = await getSupabaseServer();
  const account = await getAccount(supabase);
  if (!account) {
    const { data: claims } = await supabase.auth.getClaims();
    if (!claims?.claims.sub) redirect(routes.signIn);
    // Signed in but the account record is missing: say so instead of bouncing between pages
    return <StatusCard icon={ShieldAlert} title={PROBLEM.title} text={PROBLEM.text} email={String(claims.claims.email ?? "")} />;
  }

  if (account.status === "approved") {
    // Approved: maintenance mode, or the workspace couldn't be opened
    const settings = await getPlatformSettings(supabase);
    if (!settings?.maintenanceMode || account.isAdmin) {
      if (await getAppContext()) redirect(routes.ask);
      if (await mfaPending(supabase)) redirect(`${routes.twoFactor}?next=${encodeURIComponent(routes.ask)}`);
      // No workspace left (e.g. removed from the one they were invited to): one was asked for
      const { data: request } = await supabase
        .from("workspace_requests")
        .select("id")
        .eq("user_id", account.userId)
        .eq("status", "pending")
        .limit(1)
        .maybeSingle();
      if (request) {
        after(() => notifyAdminsOfWorkspaceRequest(request.id).catch((e) => console.error("[pending] notify", e)));
        return <StatusCard icon={Clock} title={NO_WORKSPACE.title} text={NO_WORKSPACE.text} email={account.email} />;
      }
      return <StatusCard icon={ShieldAlert} title={PROBLEM.title} text={PROBLEM.text} email={account.email} />;
    }
    // Only people who run into maintenance get the "we're back" email when it ends
    await noteMaintenanceVisitor(account.userId, account.email);
    return (
      <StatusCard
        icon={Wrench}
        title="Down for maintenance"
        text={`${settings.maintenanceMessage} We'll email you at ${account.email} as soon as Baba is back.`}
        email={account.email}
      />
    );
  }

  if (account.status === "pending_approval") await notifyAdminsOfRegistration(account.userId);
  const copy = COPY[account.status];
  return (
    <StatusCard
      icon={account.status === "pending_approval" ? Clock : ShieldAlert}
      title={copy.title}
      text={copy.text}
      reason={account.status === "pending_approval" ? null : account.reason}
      email={account.email}
    />
  );
}

function StatusCard({
  icon: Icon,
  title,
  text,
  reason,
  email,
}: {
  icon: typeof Clock;
  title: string;
  text: string;
  reason?: string | null;
  email: string;
}) {
  return (
    <div className="text-center sm:text-left">
      <div className="mx-auto mb-6 flex size-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent sm:mx-0">
        <Icon aria-hidden="true" className="size-7" />
      </div>
      <h1 className="mb-2 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{title}</h1>
      <p className="mb-4 text-sm leading-relaxed text-muted">{text}</p>
      {reason && <p className="mb-4 rounded-control border border-border bg-surface-raised p-3 text-sm text-foreground">{reason}</p>}
      <p className="mb-6 text-xs text-subtle">Signed in as {email}</p>
      <div className="flex flex-wrap justify-center gap-2 border-t border-border pt-4 sm:justify-start">
        <ButtonLink href={routes.pending} variant="secondary">
          Check again
        </ButtonLink>
        <form action={routes.signOut} method="post">
          <button type="submit" className="h-10 rounded-control px-4 text-sm text-muted transition-colors hover:text-foreground">
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}

export default function PendingPage() {
  return (
    <AuthSplitLayout
      badge={{ icon: Clock, label: "Account review" }}
      headline="Almost there."
      description="Baba does real work with real business data, so every account is approved by a person before it can be used."
      footnote="You can close this page; we'll email you."
      mobileLink={{ href: routes.signIn, label: "Sign in" }}
    >
      <Suspense fallback={<Spinner />}>
        <Status />
      </Suspense>
    </AuthSplitLayout>
  );
}
