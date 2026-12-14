"use client";

import { Bell, Building2, Copy, CreditCard, Cpu, History, KeyRound, Lock, ShieldCheck, UserPlus, Users } from "lucide-react";
import { TrustedActions } from "@/components/settings/trusted-actions";
import { ChangeLog } from "@/components/settings/change-log";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { Alert } from "@/components/ui/alert";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SpendGuardPanel, type GuardStatusView } from "@/components/settings/spend-guard-panel";
import { Input, selectClasses, selectClassesFor } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { PageHeader } from "@/components/ui/page-header";
import { Sheet } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/config/routes";
import { TIME_ZONES } from "@/config/time-zones";
import type { WorkspaceRole } from "@/lib/data/context";
import { ImageUpload } from "@/components/ui/image-upload";
import { TwoFactorSettings } from "./two-factor-settings";
import { formatCents } from "@/lib/format";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { isValidEmail } from "@/lib/validation";
import { RETENTION_CHOICES, retentionLabel } from "@/lib/baba/retention";
import { TWO_PERSON_CHOICES, type TwoPersonKind } from "@/lib/baba/two-person-core";
import { emailEnabled, notificationEvents, pushEnabled, type NotificationPrefs } from "@/config/notifications";
import { PushSettings } from "@/components/settings/push-settings";
import { QuietDigestSettings } from "@/components/settings/quiet-digest-settings";
import type { QuietHours } from "@/lib/push/quiet-hours";
import type { InviteRecord, MemberRecord, ModelInfo, WorkspaceSettings } from "@/types/app-data";
import type { Json } from "@/types/database";

type TabId = "workspace" | "team" | "ai" | "notifications" | "security" | "billing" | "changes";

const tabs: { id: TabId; label: string; icon: typeof Building2 }[] = [
  { id: "workspace", label: "Workspace", icon: Building2 },
  { id: "team", label: "Team", icon: Users },
  { id: "ai", label: "AI & spending", icon: Cpu },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "billing", label: "Usage & billing", icon: CreditCard },
  { id: "changes", label: "Change log", icon: History },
];

const ROLE_LABEL: Record<WorkspaceRole, string> = { owner: "Owner", admin: "Admin", member: "Member", viewer: "Viewer" };
const ROLE_DESCRIPTION: Record<WorkspaceRole, string> = {
  owner: "Everything, including spending limits, team and deleting the workspace.",
  admin: "Invite people, change roles, edit business instructions and spending limits.",
  member: "Use Ask Baba, create and run workflows, download files.",
  viewer: "Read conversations, activity and files. Can't start tasks.",
};



const TIMEZONES = TIME_ZONES;

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="space-y-6 p-5 sm:p-6">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{title}</h2>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {children}
    </Card>
  );
}

function Field({ id, label, children, hint }: { id: string; label: string; children: ReactNode; hint?: string }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-semibold text-muted">{label}</label>
      {children}
      {hint && <p className="mt-1.5 text-xs text-subtle">{hint}</p>}
    </div>
  );
}

function ReadOnlyNote() {
  return <p className="text-xs text-subtle">Only owners and admins can change these settings.</p>;
}

type SettingsViewProps = {
  settings: WorkspaceSettings;
  members: MemberRecord[];
  invites: InviteRecord[];
  myId: string;
  myRole: WorkspaceRole;
  model: ModelInfo;
  monthSpendCents: number;
  monthTasks: number;
  notificationPrefs: NotificationPrefs;
  signInMethods: string[];
  /** True when Gmail sending is set up on the server. */
  emailConfigured: boolean;
  /** This person's daily briefing for this workspace. */
  briefing: { enabled: boolean; hour: number };
  /** The time zone from the person's profile (the briefing's hour uses it). */
  myTimeZone: string;
  /** Open this tab first (e.g. ?tab=notifications from the getting-started checklist). */
  initialTab?: string;
  /** Limits from the workspace's plan; the lower of these and the workspace's own settings applies. */
  planLimits?: { monthlyLimitUsd: number | null; taskCapUsd: number | null };
  /** Baba's platform administrator: can raise this workspace's platform limits in Admin. */
  isPlatformAdmin?: boolean;
  /** No phone notifications during these hours (the person's own setting, all workspaces). */
  quietHours: QuietHours;
  /** This person's weekly digest email for this workspace. */
  weeklyDigest: boolean;
  /** This person's monthly "what Baba did" report for this workspace. */
  monthlyReport?: boolean;
  /** Owner/admin controls kept by Baba's server (automatic top-up, how long chats are kept); ready is false before the database update. */
  controls?: { autoTopupUsd: number; retentionDays: number | null; ready: boolean; twoPerson?: TwoPersonKind[]; twoPersonReady?: boolean };
  /** The spending guard and where the workspace stands now. */
  spendGuard?: GuardStatusView;
};

export function SettingsView({
  settings,
  members,
  invites,
  myId,
  myRole,
  model,
  monthSpendCents,
  monthTasks,
  notificationPrefs,
  signInMethods,
  emailConfigured,
  briefing,
  myTimeZone,
  initialTab,
  planLimits,
  isPlatformAdmin = false,
  quietHours,
  weeklyDigest,
  monthlyReport = false,
  controls = { autoTopupUsd: 0, retentionDays: null, ready: false },
  spendGuard = { ready: false, setting: null, resumedAt: null, check: null },
}: SettingsViewProps) {
  const router = useRouter();
  const supabase = getSupabaseBrowser();
  const { toast, showToast } = useToast();
  const canManage = myRole === "owner" || myRole === "admin";
  const isOwner = myRole === "owner";

  const [tab, setTab] = useState<TabId>(() => (tabs.some((t) => t.id === initialTab) ? (initialTab as TabId) : "workspace"));
  // The page stays alive in the background: a new ?tab= link arrives as a new prop
  const [tabLink, setTabLink] = useState(initialTab);
  if (tabLink !== initialTab) {
    setTabLink(initialTab);
    if (tabs.some((t) => t.id === initialTab)) setTab(initialTab as TabId);
  }
  const [busy, setBusy] = useState<string | null>(null);

  // Workspace
  const [ws, setWs] = useState({
    name: settings.name,
    industry: settings.industry ?? "",
    companySize: settings.companySize ?? "",
    timezone: settings.timezone,
  });
  const [wsError, setWsError] = useState<string | null>(null);

  // Spending
  const [caps, setCaps] = useState({ task: settings.taskCapUsd.toFixed(2), month: settings.monthlyLimitUsd.toFixed(2), topup: controls.autoTopupUsd.toFixed(2) });
  const [capErrors, setCapErrors] = useState<{ task?: string; month?: string; topup?: string }>({});

  // How long chats are kept ("" keeps all)
  const [retention, setRetention] = useState(controls.retentionDays === null ? "" : String(controls.retentionDays));

  // Risky steps that need a second owner or admin's OK
  const [twoPerson, setTwoPerson] = useState<TwoPersonKind[]>(controls.twoPerson ?? []);
  const managerCount = members.filter((m) => m.role === "owner" || m.role === "admin").length;

  // Team
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invite, setInvite] = useState<{ email: string; role: WorkspaceRole }>({ email: "", role: "member" });
  const [inviteError, setInviteError] = useState<string | null>(null);

  // Notifications
  const [notify, setNotify] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(notificationEvents.map(({ key }) => [key, emailEnabled(notificationPrefs, key)])),
  );
  const [notifyPush, setNotifyPush] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(notificationEvents.map(({ key }) => [key, pushEnabled(notificationPrefs, key)])),
  );

  // Daily briefing
  const [brief, setBrief] = useState(briefing);
  // The profile's time zone (quiet hours can switch it to this device's)
  const [zoneNow, setZoneNow] = useState(myTimeZone);

  async function briefingRequest(body: Record<string, unknown>, key: string) {
    setBusy(key);
    try {
      const response = await fetch("/api/briefing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await response.json().catch(() => ({}))) as { error?: string; sent?: boolean; emailed?: boolean };
      if (!response.ok) throw new Error(data.error ?? "That didn't work.");
      return data;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "That didn't work.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function saveBriefing(next: { enabled: boolean; hour: number }) {
    const previous = brief;
    setBrief(next);
    const ok = await briefingRequest({ action: "save", ...next }, "briefing");
    if (!ok) setBrief(previous);
    else showToast(next.enabled ? `Daily briefing on: every day at ${String(next.hour).padStart(2, "0")}:00.` : "Daily briefing off.");
  }

  async function sendBriefingNow() {
    const data = await briefingRequest({ action: "send_now" }, "briefing-now");
    if (data) showToast(data.emailed ? "Sent: check the bell menu and your email." : "Sent to the bell menu (email isn't set up on this server).");
  }

  // Delete workspace
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function run(key: string, action: () => PromiseLike<{ error: { message: string } | null }>, success: string, failure: string) {
    setBusy(key);
    const { error } = await action();
    setBusy(null);
    if (error) {
      showToast(`${failure}${error.message ? ` (${error.message})` : ""}`);
      return false;
    }
    showToast(success);
    router.refresh();
    return true;
  }

  async function saveWorkspace(event: FormEvent) {
    event.preventDefault();
    if (!ws.name.trim()) {
      setWsError("Enter a workspace name.");
      return;
    }
    setWsError(null);
    await run(
      "workspace",
      () =>
        supabase
          .from("workspaces")
          .update({
            name: ws.name.trim().slice(0, 100),
            industry: ws.industry || null,
            company_size: ws.companySize || null,
            timezone: ws.timezone,
          })
          .eq("id", settings.id),
      "Workspace saved.",
      "Couldn't save the workspace.",
    );
  }

  async function saveRetention(value: string) {
    const previous = retention;
    setRetention(value);
    setBusy("retention");
    const response = await fetch(`/api/workspaces/${settings.id}/controls`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDays: value === "" ? null : Number(value) }),
    }).catch(() => null);
    setBusy(null);
    if (!response?.ok) {
      const body = (await response?.json().catch(() => null)) as { error?: string } | null;
      setRetention(previous);
      showToast(body?.error ?? "Couldn't save how long chats are kept. Please try again.");
      return;
    }
    showToast(value === "" ? "Saved. All chats are kept." : `Saved. Chats with no activity for ${retentionLabel(Number(value))} are deleted (checked every hour).`);
    router.refresh();
  }

  async function saveTwoPerson(kind: TwoPersonKind, on: boolean) {
    const previous = twoPerson;
    const next = TWO_PERSON_CHOICES.map((c) => c.kind).filter((k) => (k === kind ? on : previous.includes(k)));
    setTwoPerson(next);
    setBusy("two-person");
    const response = await fetch(`/api/workspaces/${settings.id}/controls`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ twoPerson: next }),
    }).catch(() => null);
    setBusy(null);
    if (!response?.ok) {
      const body = (await response?.json().catch(() => null)) as { error?: string } | null;
      setTwoPerson(previous);
      showToast(body?.error ?? "Couldn't save two-person approval. Please try again.");
      return;
    }
    showToast(next.length ? "Saved. Those steps now need a second owner or admin's OK." : "Saved. Two-person approval is off.");
    router.refresh();
  }

  async function saveSpending(event: FormEvent) {
    event.preventDefault();
    const task = Number(caps.task);
    const month = Number(caps.month);
    const topup = caps.topup.trim() === "" ? 0 : Number(caps.topup);
    const next = {
      task: Number.isFinite(task) && task >= 0.01 && task <= 1000 ? undefined : "Enter an amount between 0.01 and 1000.",
      month: Number.isFinite(month) && month >= 1 ? (month < task ? "Must be at least the per-conversation cap." : undefined) : "Enter at least 1.",
      topup: Number.isFinite(topup) && topup >= 0 && topup <= 1000 ? undefined : "Enter an amount between 0 and 1000 (0 turns it off).",
    };
    setCapErrors(next);
    if (next.task || next.month || next.topup) return;
    // The automatic top-up is kept by Baba's server (owners and admins only)
    if (Math.round(topup * 100) !== Math.round(controls.autoTopupUsd * 100)) {
      setBusy("spending");
      const response = await fetch(`/api/workspaces/${settings.id}/controls`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoTopupUsd: Math.round(topup * 100) / 100 }),
      }).catch(() => null);
      setBusy(null);
      if (!response?.ok) {
        const body = (await response?.json().catch(() => null)) as { error?: string } | null;
        setCapErrors({ topup: body?.error ?? "Couldn't save the automatic top-up. Please try again." });
        return;
      }
    }
    await run(
      "spending",
      () =>
        supabase
          .from("workspaces")
          .update({ task_cap_usd: Math.round(task * 100) / 100, monthly_limit_usd: Math.round(month * 100) / 100 })
          .eq("id", settings.id),
      planLimits?.taskCapUsd != null && task > planLimits.taskCapUsd
        ? `Saved. Baba's platform limit for this workspace is $${planLimits.taskCapUsd.toFixed(2)} per conversation, so chats still pause at $${planLimits.taskCapUsd.toFixed(2)}.`
        : "Spending settings saved. Chats use the new cap from their next message.",
      "Couldn't save spending settings.",
    );
  }

  async function sendInvite(event: FormEvent) {
    event.preventDefault();
    const email = invite.email.trim().toLowerCase();
    if (!isValidEmail(email)) {
      setInviteError("Enter a valid email address.");
      return;
    }
    if (members.some((m) => m.email.toLowerCase() === email)) {
      setInviteError("That person is already in this workspace.");
      return;
    }
    setInviteError(null);
    setBusy("invite");
    const result = await postInvite({ email, role: invite.role });
    setBusy(null);
    if ("error" in result) {
      setInviteError(result.error);
      return;
    }
    setInviteOpen(false);
    setInvite({ email: "", role: "member" });
    showToast(result.emailSent ? `Invite emailed to ${email}.` : "Invite created. Use Copy link to send it to them.");
    router.refresh();
  }

  async function postInvite(
    body: { email: string; role: WorkspaceRole } | { resendId: string },
  ): Promise<{ emailSent: boolean } | { error: string }> {
    try {
      const response = await fetch("/api/team/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as { error?: string; emailSent?: boolean };
      return response.ok ? { emailSent: Boolean(data.emailSent) } : { error: data.error ?? "Couldn't create the invite." };
    } catch {
      return { error: "Couldn't reach the server. Check your connection." };
    }
  }

  async function resendInvite(id: string, email: string) {
    setBusy(`resend-${id}`);
    const result = await postInvite({ resendId: id });
    setBusy(null);
    showToast("error" in result ? result.error : result.emailSent ? `Invite emailed to ${email} again.` : "Email isn't set up, so nothing was sent. Use Copy link.");
  }

  function copySignUpLink(email: string) {
    const link = `${window.location.origin}${routes.signUp}?email=${encodeURIComponent(email)}`;
    void navigator.clipboard?.writeText(link).then(
      () => showToast("Sign-up link copied."),
      () => showToast(link),
    );
  }

  async function saveNotifications() {
    await run(
      "notifications",
      () =>
        supabase
          .from("notification_preferences")
          .upsert({
            user_id: myId,
            workspace_id: settings.id,
            prefs: Object.fromEntries(notificationEvents.map(({ key }) => [key, { email: notify[key], push: notifyPush[key] }])) as unknown as Json,
            updated_at: new Date().toISOString(),
          }),
      "Notification choices saved.",
      "Couldn't save notification choices.",
    );
  }

  async function signOutOthers() {
    setBusy("sessions");
    const { error } = await supabase.auth.signOut({ scope: "others" });
    setBusy(null);
    showToast(error ? "Couldn't sign out other devices." : "Signed out of all other devices.");
  }

  async function leaveWorkspace() {
    if (!window.confirm(`Leave ${settings.name}? You'll lose access to its conversations and files.`)) return;
    const { error } = await supabase.from("workspace_members").delete().eq("workspace_id", settings.id).eq("user_id", myId);
    if (error) {
      showToast("Couldn't leave the workspace.");
      return;
    }
    window.location.assign(routes.dashboard);
  }

  async function deleteWorkspace() {
    setBusy("delete");
    setDeleteError(null);
    // On the server, so a paid plan is cancelled with Stripe before the workspace goes
    const response = await fetch(`/api/workspaces/${settings.id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: confirmName }),
    }).catch(() => null);
    setBusy(null);
    if (!response?.ok) {
      const body = (await response?.json().catch(() => ({}))) as { error?: string } | undefined;
      setDeleteError(body?.error ?? "Couldn't delete the workspace. Check your connection and try again.");
      return;
    }
    window.location.assign(routes.dashboard);
  }

  // The limit that really applies: the workspace's own, or the plan's when that's lower
  const planMonthly = planLimits?.monthlyLimitUsd ?? null;
  const planTask = planLimits?.taskCapUsd ?? null;
  const limitCents = Math.round(Math.min(settings.monthlyLimitUsd, planMonthly ?? Infinity) * 100);
  const usedPct = Math.min(100, Math.round((monthSpendCents / Math.max(1, limitCents)) * 100));

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description={`Workspace, team, spending and security for ${settings.name}.`} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div role="tablist" aria-label="Settings sections" aria-orientation="vertical" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:col-span-3 lg:mx-0 lg:flex-col lg:self-start lg:rounded-card lg:border lg:border-border lg:bg-surface lg:p-2">
          {tabs.filter((t) => t.id !== "changes" || canManage).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`panel-${t.id}`}
              onClick={() => setTab(t.id)}
              className={cn(
                "flex h-10 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-control px-3 text-sm font-medium transition-colors",
                tab === t.id ? "bg-surface-raised text-accent" : "text-muted hover:bg-surface-raised hover:text-foreground",
              )}
            >
              <t.icon aria-hidden="true" className="size-4" />
              {t.label}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="space-y-6 lg:col-span-9">
          {tab === "workspace" && (
            <Section title="Workspace" description="General information about your company. Baba can use it to tailor its work.">
              <form noValidate onSubmit={saveWorkspace} className="space-y-6">
                <div className="flex items-center gap-4 border-b border-border pb-6">
                  <span aria-hidden="true" className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-card border border-border-strong bg-surface-raised text-2xl font-bold text-accent">
                    {settings.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element -- uploaded workspace logo
                      <img src={settings.logoUrl} alt="" className="size-full object-cover" />
                    ) : (
                      (ws.name.trim()[0] ?? "W").toUpperCase()
                    )}
                  </span>
                  <div className="space-y-1.5">
                    <p className="text-sm font-medium text-foreground">
                      Workspace logo <span className="text-xs font-normal text-subtle">· Your role: {ROLE_LABEL[myRole]}</span>
                    </p>
                    {canManage && (
                      <ImageUpload
                        bucket="logos"
                        crop="square"
                        folder={settings.id}
                        hasImage={Boolean(settings.logoUrl)}
                        label="Upload workspace logo"
                        onError={showToast}
                        onChange={async (url) => {
                          await run("logo", () => supabase.from("workspaces").update({ logo_url: url }).eq("id", settings.id), url ? "Logo updated." : "Logo removed.", "Couldn't save the logo.");
                        }}
                      />
                    )}
                  </div>
                </div>
                <fieldset disabled={!canManage} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Input id="ws-name" label="Workspace name" required value={ws.name} onChange={(e) => setWs({ ...ws, name: e.target.value })} error={wsError ?? undefined} />
                  <Field id="ws-industry" label="Industry">
                    <select id="ws-industry" value={ws.industry} onChange={(e) => setWs({ ...ws, industry: e.target.value })} className={selectClasses}>
                      <option value="">Not set</option>
                      <option value="software">Software & SaaS</option>
                      <option value="retail">Retail & e-commerce</option>
                      <option value="food">Food & hospitality</option>
                      <option value="agency">Agency & consulting</option>
                      <option value="finance">Finance</option>
                      <option value="health">Health & wellness</option>
                      <option value="education">Education</option>
                      <option value="other">Other</option>
                    </select>
                  </Field>
                  <Field id="ws-size" label="Company size">
                    <select id="ws-size" value={ws.companySize} onChange={(e) => setWs({ ...ws, companySize: e.target.value })} className={selectClasses}>
                      <option value="">Not set</option>
                      <option value="1-10">1–10 people</option>
                      <option value="11-50">11–50 people</option>
                      <option value="51-200">51–200 people</option>
                      <option value="201+">201+ people</option>
                    </select>
                  </Field>
                  <Field id="ws-tz" label="Timezone">
                    <select id="ws-tz" value={ws.timezone} onChange={(e) => setWs({ ...ws, timezone: e.target.value })} className={selectClasses}>
                      {(TIMEZONES.includes(ws.timezone) ? TIMEZONES : [ws.timezone, ...TIMEZONES]).map((tz) => (
                        <option key={tz} value={tz}>{tz.replace("_", " ")}</option>
                      ))}
                    </select>
                  </Field>
                </fieldset>
                {canManage ? (
                  <div className="flex justify-end">
                    <Button type="submit" loading={busy === "workspace"} loadingText="Saving…">Save changes</Button>
                  </div>
                ) : (
                  <ReadOnlyNote />
                )}
              </form>
              <div className="mt-6 border-t border-border pt-6">
                <Field id="ws-retention" label="Keep chats">
                  <select
                    id="ws-retention"
                    value={retention}
                    disabled={!canManage || !controls.ready || busy === "retention"}
                    onChange={(e) => void saveRetention(e.target.value)}
                    aria-describedby="ws-retention-hint"
                    className={selectClasses}
                  >
                    {RETENTION_CHOICES.map((days) => (
                      <option key={days ?? "all"} value={days === null ? "" : String(days)}>
                        {days === null ? retentionLabel(null) : `Delete after ${retentionLabel(days)} without activity`}
                      </option>
                    ))}
                  </select>
                </Field>
                <p id="ws-retention-hint" className="mt-1.5 text-xs text-muted">
                  {controls.ready
                    ? "Chats nobody has used for this long are deleted for everyone, with their messages and steps. Files, websites and the activity history stay. Chats that are still running or waiting for an OK are kept. Owners and admins can change this; it's recorded in the audit log."
                    : "Needs the database update 20270118090000_workspace_controls.sql (Admin → System health shows how to run it)."}
                </p>
              </div>
              <fieldset className="mt-6 border-t border-border pt-6" data-testid="two-person">
                <legend className="text-sm font-semibold text-foreground">Two-person approval</legend>
                <p id="two-person-hint" className="mt-1 text-xs text-muted">
                  For these steps, the person who asked Baba can&apos;t approve on their own: another owner or admin has to say yes. They get a
                  notification with a link to the chat. Anyone can still reject the step.
                </p>
                <div className="mt-3 space-y-2">
                  {TWO_PERSON_CHOICES.map((choice) => (
                    <label key={choice.kind} className="flex items-start gap-2.5 text-sm text-foreground">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
                        checked={twoPerson.includes(choice.kind)}
                        disabled={!isOwner || !controls.twoPersonReady || busy === "two-person" || (managerCount < 2 && !twoPerson.includes(choice.kind))}
                        onChange={(e) => void saveTwoPerson(choice.kind, e.target.checked)}
                        aria-describedby="two-person-hint"
                      />
                      <span>
                        <span className="font-medium">{choice.label}</span>
                        <span className="block text-xs text-muted">{choice.detail}</span>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted" role="note">
                  {!controls.twoPersonReady
                    ? "Needs the database update 20270126090000_two_person_approval.sql (Admin → System health shows how to run it)."
                    : !isOwner
                      ? "Only the workspace's owner can change this."
                      : managerCount < 2
                        ? "Needs at least two owners or admins: invite or promote someone in Team first."
                        : "If nobody else can approve (for example the other admin left), the step asks the usual way and it's noted in the audit log."}
                </p>
              </fieldset>
            </Section>
          )}
          {tab === "workspace" &&
            (isOwner ? (
              <Card className="border-danger/30 bg-danger/5 p-5 sm:p-6">
                <h2 className="text-sm font-semibold text-danger">Delete workspace</h2>
                <p className="mt-1 text-sm text-muted">
                  Permanently deletes {settings.name} for every member: its chats, tasks, files, memory, workflows, connected
                  apps and websites (they go offline). Its paid plan is cancelled. This can&apos;t be undone.
                </p>
                <Button
                  variant="secondary"
                  className="mt-4 border-danger text-danger hover:bg-danger/10"
                  onClick={() => {
                    setConfirmName("");
                    setDeleteError(null);
                    setDeleteOpen(true);
                  }}
                >
                  Delete workspace
                </Button>
              </Card>
            ) : (
              <p className="text-xs text-subtle">Only the workspace&apos;s owner can delete it.</p>
            ))}

          {tab === "team" && (
            <Section title="Team" description="Who can use this workspace, and what they can do.">
              {canManage && (
                <div className="flex justify-end">
                  <Button onClick={() => { setInviteError(null); setInviteOpen(true); }}>
                    <UserPlus aria-hidden="true" className="size-4" />
                    Invite member
                  </Button>
                </div>
              )}
              <ul className="divide-y divide-border rounded-xl border border-border">
                {members.map((m) => {
                  const isMe = m.userId === myId;
                  const editable = canManage && !isMe && m.role !== "owner";
                  return (
                    <li key={m.userId} className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar name={m.name} src={m.avatarUrl} />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">
                            {m.name} {isMe && <span className="text-xs text-subtle">(you)</span>}
                          </p>
                          <p className="truncate text-xs text-muted">{m.email}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {editable ? (
                          <>
                            <label htmlFor={`role-${m.userId}`} className="sr-only">Role for {m.name}</label>
                            <select
                              id={`role-${m.userId}`}
                              value={m.role}
                              disabled={busy === `role-${m.userId}`}
                              onChange={(e) =>
                                void run(
                                  `role-${m.userId}`,
                                  () => supabase.from("workspace_members").update({ role: e.target.value as WorkspaceRole }).eq("workspace_id", settings.id).eq("user_id", m.userId),
                                  `${m.name} is now ${ROLE_LABEL[e.target.value as WorkspaceRole]}.`,
                                  "Couldn't change the role.",
                                )
                              }
                              className={selectClassesFor({ size: "sm", width: "w-28" })}
                            >
                              <option value="admin">Admin</option>
                              <option value="member">Member</option>
                              <option value="viewer">Viewer</option>
                            </select>
                            {isOwner && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  if (!window.confirm(`Make ${m.name} the owner? You'll become an admin.`)) return;
                                  void run(`owner-${m.userId}`, () => supabase.rpc("transfer_ownership", { ws: settings.id, new_owner: m.userId }), `${m.name} is now the owner.`, "Couldn't transfer ownership.");
                                }}
                              >
                                Make owner
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-danger"
                              onClick={() => {
                                if (!window.confirm(`Remove ${m.name} from ${settings.name}?`)) return;
                                void run(`remove-${m.userId}`, () => supabase.from("workspace_members").delete().eq("workspace_id", settings.id).eq("user_id", m.userId), `${m.name} was removed.`, "Couldn't remove them.");
                              }}
                            >
                              Remove
                            </Button>
                          </>
                        ) : (
                          <Badge tone={m.role === "owner" ? "accent" : m.role === "admin" ? "info" : "neutral"}>{ROLE_LABEL[m.role]}</Badge>
                        )}
                        {isMe && !isOwner && (
                          <Button size="sm" variant="ghost" className="text-danger" onClick={leaveWorkspace}>
                            Leave
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
                {invites.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar name="?" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{i.email}</p>
                        <p className="truncate text-xs text-muted">
                          Invited <LocalTime iso={i.createdAt} format="relative" /> · expires <LocalTime iso={i.expiresAt} format="date" />
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral">{ROLE_LABEL[i.role]}</Badge>
                      <Badge tone="warning">Pending</Badge>
                      {emailConfigured && (
                        <Button size="sm" variant="ghost" loading={busy === `resend-${i.id}`} loadingText="Sending…" onClick={() => void resendInvite(i.id, i.email)}>
                          Resend
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => copySignUpLink(i.email)}>
                        <Copy aria-hidden="true" className="size-3.5" />
                        Copy link
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        onClick={() => void run(`revoke-${i.id}`, () => supabase.from("workspace_invites").update({ status: "revoked" }).eq("id", i.id), "Invite revoked.", "Couldn't revoke the invite.")}
                      >
                        Revoke
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              {canManage && (
                <p className="text-xs text-subtle">
                  {emailConfigured
                    ? "Invites are emailed with a sign-up link. "
                    : "Email sending isn't set up on the server, so share the invite with Copy link. "}
                  When they sign up with the invited email they join this workspace. If they already have a Baba account,
                  they&apos;ll find the invite in their workspace menu.
                </p>
              )}
              <div>
                <h3 className="mb-3 text-sm font-semibold text-foreground">What each role can do</h3>
                <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {(Object.keys(ROLE_DESCRIPTION) as WorkspaceRole[]).map((role) => (
                    <div key={role} className="rounded-control border border-border bg-surface-raised p-3">
                      <dt className="text-sm font-semibold text-foreground">{ROLE_LABEL[role]}</dt>
                      <dd className="mt-1 text-xs text-muted">{ROLE_DESCRIPTION[role]}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </Section>
          )}

          {tab === "ai" && (
            <Section title="AI & spending" description="Keep costs predictable and stay in control of what Baba does.">
              <div className="rounded-xl border border-border bg-surface-raised p-4">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted">Spent this month</span>
                  <span className="font-semibold text-foreground">
                    {formatCents(monthSpendCents)} <span className="font-normal text-subtle">of {formatCents(limitCents)}</span>
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-border" role="progressbar" aria-valuenow={usedPct} aria-valuemin={0} aria-valuemax={100} aria-label="Monthly limit used">
                  <div className={cn("h-full rounded-full", usedPct >= 90 ? "bg-danger" : usedPct >= 70 ? "bg-warning" : "bg-accent")} style={{ width: `${usedPct}%` }} />
                </div>
              </div>
              <form noValidate onSubmit={saveSpending} className="space-y-6">
                <fieldset disabled={!canManage} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Input
                    id="cap-task"
                    type="number"
                    min="0.01"
                    step="0.01"
                    label="Spending cap per conversation ($)"
                    value={caps.task}
                    onChange={(e) => setCaps({ ...caps, task: e.target.value })}
                    error={capErrors.task}
                    hint={`Baba pauses when a conversation reaches this. Click Continue to add the same amount again. Applies to existing chats too, from their next message.${planTask !== null ? ` Baba's platform limit for this workspace: $${planTask.toFixed(2)}; the lower amount applies.` : ""}`}
                  />
                  <Input
                    id="cap-month"
                    type="number"
                    min="1"
                    step="1"
                    label="Monthly spending limit ($)"
                    value={caps.month}
                    onChange={(e) => setCaps({ ...caps, month: e.target.value })}
                    error={capErrors.month}
                    hint={`New tasks are blocked once the workspace spends this much in a month.${planMonthly !== null ? ` Your plan allows up to $${planMonthly.toFixed(2)} a month; the lower amount applies (see Usage & billing to change plan).` : ""}`}
                  />
                  <div className="sm:col-span-2">
                    <Input
                      id="cap-topup"
                      type="number"
                      min="0"
                      step="1"
                      label="Automatic top-up per conversation each month ($)"
                      value={caps.topup}
                      onChange={(e) => setCaps({ ...caps, topup: e.target.value })}
                      error={capErrors.topup}
                      disabled={!controls.ready}
                      hint={
                        controls.ready
                          ? "When a conversation reaches its cap, Baba raises it by the per-conversation amount and keeps going, up to this much extra per conversation each month (never past the monthly limit). The chat shows each raise. 0 turns it off: Baba pauses and asks, as before."
                          : "Needs the database update 20270118090000_workspace_controls.sql (Admin → System health shows how to run it)."
                      }
                    />
                  </div>
                </fieldset>
                {planTask !== null && settings.taskCapUsd > planTask && (
                  <Alert variant="warning" title={`Chats pause at $${planTask.toFixed(2)}, not $${settings.taskCapUsd.toFixed(2)}`}>
                    Baba&apos;s platform limit for this workspace is ${planTask.toFixed(2)} per conversation, and the lower amount always applies.{" "}
                    {isPlatformAdmin ? (
                      <>
                        As the platform admin you can raise it for this workspace in{" "}
                        <a href={`${routes.admin}/workspaces`} className="font-medium underline">
                          Admin → Workspaces → Plan &amp; limits
                        </a>
                        .
                      </>
                    ) : (
                      "To go higher, ask Baba's platform administrator to raise this workspace's limit (or change plan in Usage & billing)."
                    )}
                  </Alert>
                )}
                <div className="rounded-xl border border-border bg-surface-raised p-4">
                  <p className="text-sm font-semibold text-foreground">
                    Model: <span className="text-accent">{model.label}</span>
                    {model.testMode && <Badge tone="warning" className="ml-2">Test mode</Badge>}
                    {model.profile === "budget" && <Badge tone="neutral" className="ml-2">Budget mode</Badge>}
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {model.testMode
                      ? "Running on the cheapest model while you test. It switches to Claude Sonnet 5.5 for full quality when testing is done."
                      : model.profile === "budget"
                        ? "Low-cost mode: every agent runs on Claude Haiku 5.5, except the Website Builder, which uses Claude Sonnet 5.5 for better websites."
                        : "Strong quality at a sensible cost for every agent."}
                  </p>
                </div>
                <div className="flex items-start justify-between gap-4 rounded-xl border border-border bg-surface-raised p-4">
                  <div>
                    <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <Lock aria-hidden="true" className="size-4 text-warning" />
                      Always ask before sensitive actions
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      Sending emails, posting messages and changing records always need approval. This can&apos;t be turned off. The only exceptions are the trusted
                      actions below, which an owner or admin chooses.
                    </p>
                  </div>
                  <Switch checked disabled label="Always ask before sensitive actions (always on)" />
                </div>
                {canManage ? (
                  <div className="flex justify-end">
                    <Button type="submit" loading={busy === "spending"} loadingText="Saving…">Save spending settings</Button>
                  </div>
                ) : (
                  <ReadOnlyNote />
                )}
              </form>
              <SpendGuardPanel workspaceId={settings.id} canManage={canManage} initial={spendGuard} />
              <TrustedActions workspaceId={settings.id} canManage={canManage} members={members} />
            </Section>
          )}

          {tab === "notifications" && (
            <Section title="Notifications" description="How Baba tells you about tasks you start: by email, and on your phone or computer. The bell at the top always shows recent activity.">
              <PushSettings />
              {!emailConfigured && (
                <Alert variant="info">Email sending isn&apos;t set up on the server yet, so these are saved but no emails go out.</Alert>
              )}
              <ul className="divide-y divide-border rounded-xl border border-border">
                <li className="flex items-center justify-end gap-4 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-subtle" aria-hidden="true">
                  <span className="w-11 text-center">Email</span>
                  <span className="w-11 text-center">Phone</span>
                </li>
                {notificationEvents.map(({ key, label, description }) => (
                  <li key={key} className="flex items-center justify-between gap-4 p-3.5">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{label}</p>
                      <p className="text-xs text-muted">{description}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-4">
                      <Switch checked={notify[key]} onChange={(on) => setNotify({ ...notify, [key]: on })} label={`Email me: ${label}`} />
                      <Switch
                        checked={notifyPush[key]}
                        onChange={(on) => setNotifyPush({ ...notifyPush, [key]: on })}
                        label={`Notify my phone and computer: ${label}`}
                      />
                    </div>
                  </li>
                ))}
              </ul>
              <div className="flex justify-end">
                <Button onClick={saveNotifications} loading={busy === "notifications"} loadingText="Saving…">Save notifications</Button>
              </div>
              <QuietDigestSettings
                quietHours={quietHours}
                weeklyDigest={weeklyDigest}
                monthlyReport={monthlyReport}
                timeZone={zoneNow}
                canGetDigest={myRole !== "viewer"}
                onTimeZoneSaved={setZoneNow}
              />
            </Section>
          )}

          {tab === "notifications" && (
            <Section
              title="Daily briefing"
              description="A short summary each morning: today's calendar, new emails, overdue invoices, shop sales and what Baba did. Sent to the bell menu and by email."
            >
              {myRole === "viewer" ? (
                <p className="text-sm text-muted">Viewers don&apos;t get the daily briefing in this workspace, because it shows the workspace&apos;s email and money details.</p>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-3.5">
                    <div>
                      <p className="text-sm font-medium text-foreground">Send me a daily briefing</p>
                      <p className="text-xs text-muted">Off by default. Turn it off again any time.</p>
                    </div>
                    <Switch
                      checked={brief.enabled}
                      disabled={busy === "briefing"}
                      onChange={(on) => void saveBriefing({ ...brief, enabled: on })}
                      label="Send me a daily briefing"
                    />
                  </div>
                  <Field id="briefing-hour" label="Time" hint={`Your time zone: ${zoneNow} (change it on your Profile page).`}>
                    <select
                      id="briefing-hour"
                      value={brief.hour}
                      disabled={!brief.enabled || busy === "briefing"}
                      onChange={(e) => void saveBriefing({ ...brief, hour: Number(e.target.value) })}
                      className={selectClasses}
                    >
                      {Array.from({ length: 24 }, (_, h) => (
                        <option key={h} value={h}>
                          {String(h).padStart(2, "0")}:00
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div className="flex justify-end">
                    <Button variant="secondary" onClick={sendBriefingNow} loading={busy === "briefing-now"} loadingText="Sending…">
                      Send me one now
                    </Button>
                  </div>
                </>
              )}
            </Section>
          )}

          {tab === "security" && (
            <>
              <Section title="Sign-in methods" description="How you sign in to Baba.">
                <ul className="space-y-2">
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised p-3.5">
                    <span className="flex items-center gap-3 text-sm text-foreground">
                      <KeyRound aria-hidden="true" className="size-4 text-accent" /> Email and password
                    </span>
                    {signInMethods.includes("email") ? <Badge tone="success">On</Badge> : <Badge tone="neutral">Not set up</Badge>}
                  </li>
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised p-3.5">
                    <span className="text-sm text-foreground">Google</span>
                    {signInMethods.includes("google") ? <Badge tone="success">On</Badge> : <Badge tone="neutral">Not linked</Badge>}
                  </li>
                </ul>
                <TwoFactorSettings />
              </Section>
              <Section title="Sessions" description="Signed in on a shared or lost device? Sign it out from here.">
                <Button variant="secondary" onClick={signOutOthers} loading={busy === "sessions"} loadingText="Signing out…">
                  Sign out of all other devices
                </Button>
              </Section>
            </>
          )}

          {tab === "changes" && canManage && (
            <Section title="Change log" description="Who changed what in this workspace: settings, team, invites, workflows, memory, documents, connected apps and websites. Only owners and admins see this.">
              <ChangeLog workspaceId={settings.id} members={members} />
            </Section>
          )}

          {tab === "billing" && (
            <Section title="Usage & billing" description="Your plan and what you've used this month.">
              <div className="flex flex-col justify-between gap-4 rounded-card border border-border bg-surface-raised p-5 sm:flex-row sm:items-center">
                <div>
                  <p className="text-sm font-semibold text-foreground">Plan, payments and invoices</p>
                  <p className="mt-1 text-xs text-muted">Choose or change your plan, update payment details and download invoices on the Usage &amp; billing page.</p>
                </div>
                <ButtonLink href={routes.usage} variant="secondary">
                  <CreditCard aria-hidden="true" className="size-4" />
                  Open Usage &amp; billing
                </ButtonLink>
              </div>
              <div>
                <h3 className="mb-3 text-sm font-semibold text-foreground">This month</h3>
                <table className="w-full text-left text-sm">
                  <tbody className="divide-y divide-border rounded-xl border border-border">
                    {[
                      ["Tasks", String(monthTasks)],
                      ["Spend (list prices)", formatCents(monthSpendCents)],
                      ["Monthly limit", formatCents(limitCents)],
                      ["Team members", String(members.length)],
                    ].map(([k, v]) => (
                      <tr key={k}>
                        <th scope="row" className="px-4 py-3 font-medium text-foreground">{k}</th>
                        <td className="px-4 py-3 text-right text-muted">{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}
        </div>
      </div>

      <Sheet open={inviteOpen} onClose={() => setInviteOpen(false)} side="center" title="Invite a team member">
        <form noValidate className="space-y-4 p-4" onSubmit={sendInvite}>
          {inviteError && <Alert variant="error">{inviteError}</Alert>}
          <Input id="invite-email" type="email" label="Work email" required placeholder="colleague@company.com" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} />
          <Field id="invite-role" label="Role" hint={ROLE_DESCRIPTION[invite.role]}>
            <select id="invite-role" value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value as WorkspaceRole })} className={selectClasses}>
              <option value="admin">Admin</option>
              <option value="member">Member</option>
              <option value="viewer">Viewer</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button variant="secondary" onClick={() => setInviteOpen(false)}>Cancel</Button>
            <Button type="submit" loading={busy === "invite"} loadingText="Creating…">Create invite</Button>
          </div>
        </form>
      </Sheet>

      <Sheet open={deleteOpen} onClose={() => setDeleteOpen(false)} side="center" title="Delete workspace">
        <div className="space-y-4 p-4">
          <p className="text-sm text-muted">
            This permanently deletes <strong className="text-foreground">{settings.name}</strong> and everything in it, for every member.
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>Chats, tasks, files, memory, workflows and connected apps are deleted.</li>
            <li>Its websites go offline.</li>
            <li>Its paid plan, if it has one, is cancelled.</li>
            <li>The other members are told by email and in the app. Their Baba accounts stay.</li>
          </ul>
          <p className="text-sm font-medium text-danger">This can&apos;t be undone. Type the workspace&apos;s name to confirm.</p>
          {deleteError && <Alert variant="error">{deleteError}</Alert>}
          <Input id="delete-confirm" label="Workspace name" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={settings.name} />
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button variant="secondary" onClick={() => setDeleteOpen(false)}>Cancel</Button>
            <Button variant="danger" disabled={confirmName.trim() !== settings.name.trim()} loading={busy === "delete"} loadingText="Deleting…" onClick={deleteWorkspace}>
              Delete workspace
            </Button>
          </div>
        </div>
      </Sheet>
      {toast}
    </div>
  );
}
