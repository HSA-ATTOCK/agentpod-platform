import type { Metadata } from "next";
import Link from "next/link";
import { WorkspaceDeleteButton, WorkspaceLimitsButton } from "@/components/admin/admin-controls";
import { AdminPage } from "@/components/admin/admin-page";
import { AdminTable, Td } from "@/components/admin/admin-table";
import { inputClasses } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import { formatCents } from "@/lib/format";
import { getPlatformSettings } from "@/lib/platform/account";
import { requirePlatformAdmin } from "@/lib/platform/admin";
import { listAdminWorkspaces, listAgents, listPlans } from "@/lib/platform/admin-data";

export const metadata: Metadata = { title: "Workspaces" };

async function Content({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const [ctx, params] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const [all, plans, agents, platform] = await Promise.all([listAdminWorkspaces(ctx), listPlans(ctx), listAgents(ctx), getPlatformSettings(ctx.db)]);
  const q = (typeof params.q === "string" ? params.q : "").trim().toLowerCase().slice(0, 100);
  const workspaces = q ? all.filter((w) => w.name.toLowerCase().includes(q) || w.ownerEmail?.toLowerCase().includes(q)) : all;
  const planName = new Map(plans.map((p) => [p.id, p.name]));
  const specialists = agents.filter((a) => a.category === "specialist").map((a) => ({ key: a.key, name: a.name }));
  return (
    <div className="space-y-4">
    <form action={`${routes.admin}/workspaces`} className="flex gap-2">
      <div className="w-80 max-w-full">
        <input name="q" defaultValue={params.q} placeholder="Search by workspace name or owner email" aria-label="Search workspaces" className={inputClasses} />
      </div>
    </form>
    <AdminTable head={["Workspace", "Plan & limits", "This month", "Members", "Usage", ""]} empty={workspaces.length ? undefined : q ? "No workspaces match." : "No workspaces."}>
      {workspaces.map((w) => {
        const plan = w.limits?.planId ? plans.find((p) => p.id === w.limits!.planId) : undefined;
        const cap = w.limits?.monthlyLimitUsd ?? (plan ? Number(plan.monthly_limit_usd) : null);
        // Per conversation: this workspace's override, else its plan's, else the platform default (as in lib/platform/limits)
        const platformTaskCap = w.limits?.taskCapUsd ?? (plan ? Number(plan.task_cap_usd) : (platform?.defaultTaskCapUsd ?? null));
        const usedTaskCap = platformTaskCap === null ? w.ownTaskCapUsd : Math.min(w.ownTaskCapUsd, platformTaskCap);
        return (
          <tr key={w.id}>
            <Td>
              <Link href={`${routes.admin}/workspaces/${w.id}`} className="font-medium text-accent hover:underline">
                {w.name}
              </Link>
              <p className="text-xs text-muted">{w.ownerEmail ?? "No owner"}</p>
              <p className="text-[11px] text-subtle">
                Created <LocalTime iso={w.createdAt} format="date" />
              </p>
            </Td>
            <Td className="text-xs">
              <p>{w.limits?.planId ? planName.get(w.limits.planId) : "No plan"}</p>
              <p className="text-muted">Platform cap: {cap ? `$${cap}/month` : "none"}{w.limits?.dailyLimitUsd ? ` · $${w.limits.dailyLimitUsd}/day` : ""}</p>
              <p className="text-muted">Their own limit: ${w.ownMonthlyLimitUsd}/month</p>
              <p className="text-muted">
                Per conversation: ${usedTaskCap.toFixed(2)} used
                {platformTaskCap !== null && w.ownTaskCapUsd > platformTaskCap && (
                  <span className="text-warning"> (they set ${w.ownTaskCapUsd.toFixed(2)}; {w.limits?.taskCapUsd != null ? "your override" : plan ? "the plan" : "the platform default"} allows ${platformTaskCap.toFixed(2)})</span>
                )}
              </p>
              {w.limits?.allowedAgents && <p className="text-warning">Agents limited: {w.limits.allowedAgents.join(", ") || "none"}</p>}
              {w.limits?.note && <p className="text-subtle">{w.limits.note}</p>}
            </Td>
            <Td>{formatCents(w.spendMonthCents)}</Td>
            <Td>{w.members}</Td>
            <Td className="text-xs">
              {w.integrations} connections
              <br />
              {w.workflows} workflows
            </Td>
            <Td>
              <div className="flex flex-col items-start gap-1.5">
                <WorkspaceLimitsButton
                  workspaceId={w.id}
                  workspaceName={w.name}
                  plans={plans.map((p) => ({ id: p.id, name: p.name }))}
                  agents={specialists}
                  limits={w.limits}
                />
                <WorkspaceDeleteButton workspaceId={w.id} name={w.name} members={w.members} />
              </div>
            </Td>
          </tr>
        );
      })}
    </AdminTable>
    </div>
  );
}

export default function WorkspacesPage(props: { searchParams: Promise<{ q?: string }> }) {
  return (
    <AdminPage title="Workspaces" description="Customer organisations. Open one to read its chats and everything in it. Set a plan, spending caps (enforced before every task) and which agents they may use.">
      <Content searchParams={props.searchParams} />
    </AdminPage>
  );
}
