import type { Metadata } from "next";
import { AccountActions, WorkspaceRequestActions } from "@/components/admin/admin-controls";
import { AdminPage } from "@/components/admin/admin-page";
import { AdminTable, Td } from "@/components/admin/admin-table";
import { WaitlistActions } from "@/components/admin/landing-controls";
import { Badge } from "@/components/ui/badge";
import { LocalTime } from "@/components/ui/local-time";
import { requirePlatformAdmin } from "@/lib/platform/admin";
import { listAdminUsers } from "@/lib/platform/admin-data";
import { listWaitlist } from "@/lib/platform/waitlist";
import { listWorkspaceRequests } from "@/lib/platform/workspace-requests";

const WAITLIST_TONE = { waiting: "warning", invited: "accent", joined: "success", declined: "neutral" } as const;
const WAITLIST_LABEL = { waiting: "Waiting", invited: "Invited", joined: "Joined", declined: "Declined" } as const;

export const metadata: Metadata = { title: "Registrations" };

async function Content() {
  const ctx = await requirePlatformAdmin();
  const [users, requests, waitlist] = await Promise.all([listAdminUsers(ctx, "pending_approval"), listWorkspaceRequests(ctx), listWaitlist(ctx)]);
  const waiting = waitlist.entries.filter((e) => e.status === "waiting").length;
  return (
    <>
    <AdminTable head={["Person", "Signed up", "Email confirmed", "Decision"]} empty={users.length ? undefined : "Nobody is waiting for approval."}>
      {users.map((u) => (
        <tr key={u.id}>
          <Td>
            <p className="font-medium">{u.name}</p>
            <p className="text-xs text-muted">{u.email}</p>
          </Td>
          <Td>
            <LocalTime iso={u.createdAt} />
          </Td>
          <Td>{u.emailConfirmed ? "Yes" : <span className="text-warning">Not yet</span>}</Td>
          <Td>
            <AccountActions userId={u.id} email={u.email} status={u.status} isAdmin={u.isAdmin} isSelf={u.id === ctx.user.id} />
          </Td>
        </tr>
      ))}
    </AdminTable>

    <section id="workspace-requests" className="scroll-mt-20 space-y-3">
      <div>
        <h2 className="text-base font-semibold text-foreground">Workspace requests</h2>
        <p className="text-sm text-muted">New workspaces wait here until you approve them. Approving creates the workspace with that person as its owner; they get an email either way.</p>
      </div>
      <AdminTable head={["Workspace", "Asked by", "Asked", "Decision"]} empty={requests.length ? undefined : "No workspace requests waiting."}>
        {requests.map((r) => (
          <tr key={r.id}>
            <Td>
              <p className="font-medium">{r.name}</p>
            </Td>
            <Td>
              <p>{r.userName}</p>
              <p className="text-xs text-muted">{r.userEmail}</p>
              <p className="text-[11px] text-subtle">Owns {r.ownedWorkspaces} workspace{r.ownedWorkspaces === 1 ? "" : "s"}</p>
            </Td>
            <Td>
              <LocalTime iso={r.createdAt} />
            </Td>
            <Td>
              <WorkspaceRequestActions requestId={r.id} name={r.name} email={r.userEmail} />
            </Td>
          </tr>
        ))}
      </AdminTable>
    </section>

    <section id="waitlist" className="scroll-mt-20 space-y-3">
      <div>
        <h2 className="text-base font-semibold text-foreground">
          Waitlist{waiting > 0 && <span className="ml-2 text-sm font-normal text-muted">{waiting} waiting</span>}
        </h2>
        <p className="text-sm text-muted">
          People who joined from the home page. Invite emails them a sign-up link, and their account is approved as soon as they confirm their email. Decline sends no email.
        </p>
      </div>
      {!waitlist.available ? (
        <p className="rounded-control border border-border p-4 text-sm text-muted">
          The waitlist isn&apos;t set up yet. Run supabase/migrations/20261211090000_websites_and_waitlist.sql in Supabase.
        </p>
      ) : (
        <AdminTable head={["Person", "Wants Baba to", "Joined", "Status", "Decision"]} empty={waitlist.entries.length ? undefined : "Nobody has joined the waitlist yet."}>
          {waitlist.entries.map((e) => (
            <tr key={e.id}>
              <Td>
                <p className="font-medium">{e.name || e.email}</p>
                {e.name && <p className="text-xs text-muted">{e.email}</p>}
                {e.company && <p className="text-xs text-muted">{e.company}</p>}
              </Td>
              <Td>
                <p className="max-w-xs whitespace-pre-wrap break-words text-sm">{e.useCase || <span className="text-subtle">Not said</span>}</p>
                {(e.planKey || (e.source && e.source !== "home")) && (
                  <p className="mt-1 text-[11px] text-subtle">
                    {e.planKey && <>Plan: {e.planKey}</>}
                    {e.planKey && e.source && e.source !== "home" && " · "}
                    {e.source && e.source !== "home" && <>From: {e.source}</>}
                  </p>
                )}
              </Td>
              <Td>
                <LocalTime iso={e.createdAt} />
              </Td>
              <Td>
                <Badge tone={WAITLIST_TONE[e.status]}>{WAITLIST_LABEL[e.status]}</Badge>
                {e.status === "invited" && e.invitedAt && (
                  <p className="mt-1 text-[11px] text-subtle">
                    <LocalTime iso={e.invitedAt} />
                  </p>
                )}
              </Td>
              <Td>
                <WaitlistActions entryId={e.id} email={e.email} status={e.status} />
              </Td>
            </tr>
          ))}
        </AdminTable>
      )}
    </section>
    </>
  );
}

export default function RegistrationsPage() {
  return (
    <AdminPage title="Registration requests" description="New accounts, new workspaces and the home page waitlist. Accounts and workspaces wait here until you approve or reject them.">
      <Content />
    </AdminPage>
  );
}
