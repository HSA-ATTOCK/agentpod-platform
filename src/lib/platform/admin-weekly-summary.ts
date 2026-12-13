/**
 * The weekly admin report's words (no database, so unit tests use it directly): last week's
 * errors, stuck chats, AI spending and new people, each with a link to the Admin page to look at.
 * Error reports aren't emailed one by one any more; this one email a week replaces them.
 */

export type AdminWeekError = {
  fingerprint: string;
  source: string;
  message: string;
  count: number;
  first_seen: string;
  last_seen: string;
  resolved_at: string | null;
};

export type AdminWeekInput = {
  /** The Monday (YYYY-MM-DD) the report is sent on. */
  weekOf: string;
  /** Start of the seven days it covers (ISO). */
  since: string;
  origin: string;
  /** Error kinds that happened during the week. */
  errors: AdminWeekError[];
  /** Error kinds not marked resolved, in total. */
  openErrors: number;
  stuckChats: number;
  tasks: { status: string; cost_cents: number | null; workspace_id: string }[];
  previousCents: number;
  workspaceNames: Record<string, string>;
  newAccounts: number;
  pendingAccounts: number;
  pendingWorkspaces: number;
  waitlistNew: number;
};

export type AdminWeekSection = { title: string; lines: string[]; link: { label: string; url: string } };
export type AdminWeek = { heading: string; summary: string; sections: AdminWeekSection[] };

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (text: string, max = 110) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
const dayLabel = (date: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long" }).format(new Date(`${date}T12:00:00Z`));

export function summarizeAdminWeek(input: AdminWeekInput): AdminWeek {
  const link = (label: string, path: string) => ({ label, url: `${input.origin}${path}` });

  // Errors
  const fresh = input.errors.filter((e) => e.first_seen >= input.since).length;
  const errorLines = input.errors.length
    ? [
        `${plural(input.errors.length, "kind")} of error this week (${fresh} new). ${input.openErrors} still open in total.`,
        ...[...input.errors]
          .sort((a, b) => b.count - a.count)
          .slice(0, 5)
          .map((e) => `[${e.source}] ${clip(e.message)} (${plural(e.count, "time")} in total)`),
      ]
    : [`No errors this week.${input.openErrors ? ` ${input.openErrors} older ${input.openErrors === 1 ? "one is" : "ones are"} still open.` : ""}`];

  // Stuck chats
  const stuckLines = input.stuckChats
    ? [`${plural(input.stuckChats, "chat")} look${input.stuckChats === 1 ? "s" : ""} stuck. Open System health to check and fix ${input.stuckChats === 1 ? "it" : "them"}.`]
    : ["No stuck chats."];

  // Spending
  const cents = input.tasks.reduce((sum, t) => sum + (t.cost_cents ?? 0), 0);
  const failed = input.tasks.filter((t) => t.status === "failed").length;
  let change = "";
  if (input.previousCents > 0) {
    const pct = Math.round(((cents - input.previousCents) / input.previousCents) * 100);
    change = pct === 0 ? " (the same as last week)" : ` (${pct > 0 ? "up" : "down"} ${Math.abs(pct)}% from last week)`;
  } else if (cents > 0) change = " (nothing the week before)";
  const byWorkspace = new Map<string, number>();
  for (const t of input.tasks) byWorkspace.set(t.workspace_id, (byWorkspace.get(t.workspace_id) ?? 0) + (t.cost_cents ?? 0));
  const top = [...byWorkspace.entries()]
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([id, c]) => `${input.workspaceNames[id] ?? "A deleted workspace"}: ${money(c)}`);
  const spendLines = [`${money(cents)} spent on AI this week${change}.`, `${plural(input.tasks.length, "task")}, ${failed} failed.`, ...top];

  // People
  const peopleLines = [
    `${plural(input.newAccounts, "new account")}.`,
    input.pendingAccounts ? `${plural(input.pendingAccounts, "person", "people")} waiting for approval.` : "Nobody waiting for approval.",
    ...(input.pendingWorkspaces ? [`${plural(input.pendingWorkspaces, "new workspace")} waiting for approval.`] : []),
    ...(input.waitlistNew ? [`${input.waitlistNew} joined the waitlist.`] : []),
  ];

  const summaryParts = [
    input.errors.length ? `${plural(input.errors.length, "kind")} of error` : "no errors",
    ...(input.stuckChats ? [plural(input.stuckChats, "stuck chat")] : []),
    `${money(cents)} spent`,
    ...(input.pendingAccounts + input.pendingWorkspaces ? [`${input.pendingAccounts + input.pendingWorkspaces} waiting for approval`] : []),
  ];

  return {
    heading: `Baba this week (week of ${dayLabel(input.weekOf)})`,
    summary: `${summaryParts.join(", ")}.`.replace(/^./, (c) => c.toUpperCase()),
    sections: [
      { title: "Errors", lines: errorLines, link: link("Open Errors", "/admin/errors") },
      { title: "Stuck chats", lines: stuckLines, link: link("Open System health", "/admin/health") },
      { title: "AI spending", lines: spendLines, link: link("Open Usage", "/admin/usage") },
      { title: "People", lines: peopleLines, link: link("Open Registrations", "/admin/registrations") },
    ],
  };
}
