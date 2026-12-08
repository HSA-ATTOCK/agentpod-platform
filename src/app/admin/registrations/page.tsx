import type { Metadata } from "next";
import { AccountActions, WorkspaceRequestActions } from "@/components/admin/admin-controls";
import { AdminPage } from "@/components/admin/admin-page";
import { AdminTable, Td } from "@/components/admin/admin-table";
import { LocalTime } from "@/components/ui/local-time";
import { requirePlatformAdmin } from "@/lib/platform/admin";
import { listAdminUsers } from "@/lib/platform/admin-data";
import { listWorkspaceRequests } from "@/lib/platform/workspace-requests";

export const metadata: Metadata = { title: "Registrations" };

async function Content() {
  const ctx = await requirePlatformAdmin();
  const [users, requests] = await Promise.all([listAdminUsers(ctx, "pending_approval"), listWorkspaceRequests(ctx)]);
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
    </>
  );
}

export default function RegistrationsPage() {
  return (
    <AdminPage title="Registration requests" description="New accounts and new workspaces wait here until you approve or reject them. People get an email either way.">
      <Content />
    </AdminPage>
  );
}
