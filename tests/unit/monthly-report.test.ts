import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { monthLabel, monthRange, reportDueMonth } from "../../src/lib/briefing/time";
import { summarizeMonth, type MonthTask } from "../../src/lib/briefing/monthly-summary";
import { monthlyReportEmail } from "../../src/lib/email/templates";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("monthly report: due on the 1st from 08:00 local time, for the month before", () => {
  assert.equal(reportDueMonth("UTC", null, new Date("2026-12-01T08:30:00Z")), "2026-11-01");
  assert.equal(reportDueMonth("UTC", null, new Date("2026-12-01T07:59:00Z")), null, "not before 08:00");
  assert.equal(reportDueMonth("UTC", "2026-11-01", new Date("2026-12-01T09:00:00Z")), null, "already sent");
  assert.equal(reportDueMonth("UTC", "2026-10-01", new Date("2026-12-01T09:00:00Z")), "2026-11-01");
  assert.equal(reportDueMonth("UTC", null, new Date("2027-01-01T09:00:00Z")), "2026-12-01", "January reports on December");
  assert.equal(reportDueMonth("UTC", null, new Date("2026-11-15T09:00:00Z")), null, "not mid-month");
});

test("monthly report: a missed 1st (server down, maintenance) still goes out on the 2nd or 3rd, not later", () => {
  assert.equal(reportDueMonth("UTC", null, new Date("2026-12-02T01:00:00Z")), "2026-11-01");
  assert.equal(reportDueMonth("UTC", null, new Date("2026-12-03T23:00:00Z")), "2026-11-01");
  assert.equal(reportDueMonth("UTC", null, new Date("2026-12-04T09:00:00Z")), null, "switched on later in the month: wait for the next 1st");
});

test("monthly report: follows the person's time zone", () => {
  // 03:00 on 1 December in Karachi: too early
  assert.equal(reportDueMonth("Asia/Karachi", null, new Date("2026-11-30T22:00:00Z")), null);
  // 08:30 on 1 December in Karachi
  assert.equal(reportDueMonth("Asia/Karachi", null, new Date("2026-12-01T03:30:00Z")), "2026-11-01");
  // 07:00 on 1 December in New York
  assert.equal(reportDueMonth("America/New_York", null, new Date("2026-12-01T12:00:00Z")), null);
  // Still 30 November in New York
  assert.equal(reportDueMonth("America/New_York", null, new Date("2026-12-01T03:00:00Z")), null);
});

test("monthly report: a month runs from local midnight on the 1st to local midnight on the next 1st", () => {
  const karachi = monthRange("Asia/Karachi", "2026-11-01");
  assert.equal(new Date(karachi.start).toISOString(), "2026-10-31T19:00:00.000Z");
  assert.equal(new Date(karachi.end).toISOString(), "2026-11-30T19:00:00.000Z");
  const december = monthRange("UTC", "2026-12-01");
  assert.equal(new Date(december.end).toISOString(), "2027-01-01T00:00:00.000Z");
  assert.equal(monthLabel("2026-11-01"), "November 2026");
  assert.equal(monthLabel("2026-12-01"), "December 2026");
});

const task = (over: Partial<MonthTask>): MonthTask => ({
  status: "succeeded",
  cost_cents: 0,
  workflow_id: null,
  request: "Do something",
  finished_at: "2026-11-10T10:00:00Z",
  agents: ["Baba"],
  ...over,
});

const busyMonth = {
  workspaceName: "Acme",
  month: "2026-11-01",
  tasks: [
    task({ request: "Build a website for the bakery", cost_cents: 2000, agents: ["Baba", "Website Builder", "QA Reviewer"] }),
    task({ request: "Research three competitors", cost_cents: 1500, agents: ["Baba", "Researcher"] }),
    task({ request: "Write the newsletter", cost_cents: 567, agents: ["Baba", "Writer"], workflow_id: "w1" }),
    task({ request: "Write the second newsletter", cost_cents: 300, agents: ["Baba", "Writer"], workflow_id: "w1" }),
    task({ request: "Find new leads", cost_cents: 200, agents: ["Baba", "Researcher"] }),
    task({ request: "Update the price list", cost_cents: 0, status: "failed", agents: ["Baba", "Researcher"] }),
    task({ request: "Still running", status: "running", cost_cents: 0 }),
  ],
  previous: { tasks: 3, cents: 120 },
  approvals: 4,
  formReplies: 2,
  filesMade: 5,
  sitesPublished: 1,
  deploys: 2,
};

test("monthly report: says what Baba did, what it cost, and how that compares with the month before", () => {
  const report = summarizeMonth(busyMonth);
  assert.equal(report.heading, "What Baba did in Acme: November 2026");
  assert.equal(report.sections[0].title, "What got done");
  assert.deepEqual(report.sections[0].lines, [
    "7 tasks: 5 finished, 1 didn't finish.",
    "Spent $45.67 on Baba's work.",
    "2 workflow runs on schedule or by trigger.",
    "4 actions you approved.",
    "5 files made (documents, spreadsheets and more).",
    "1 website published.",
    "2 deploys to Vercel.",
    "2 new form replies on your websites.",
  ]);
  assert.equal(report.summary, "7 tasks: 5 finished, 1 didn't finish.");
  const titles = report.sections.map((s) => s.title);
  assert.deepEqual(titles, ["What got done", "Compared with October", "Busiest helpers", "Where the money went", "Didn't finish"]);
  assert.deepEqual(report.sections[1].lines, ["Tasks: 7 (October: 3).", "Spent: $45.67 (October: $1.20)."]);
  // Baba is on every task, so it isn't listed; ties keep the order they were first seen
  assert.deepEqual(report.sections[2].lines, ["Researcher: 3 tasks", "Writer: 2 tasks", "Website Builder: 1 task"]);
  assert.deepEqual(report.sections[3].lines, [
    "$20.00: Build a website for the bakery",
    "$15.00: Research three competitors",
    "$5.67: Write the newsletter",
  ]);
  assert.deepEqual(report.sections[4].lines, ["Update the price list"]);
});

test("monthly report: a quiet month says so and leaves out the empty parts", () => {
  const report = summarizeMonth({ ...busyMonth, tasks: [], previous: { tasks: 0, cents: 0 }, approvals: 0, formReplies: 1, filesMade: 0, sitesPublished: 0, deploys: 0 });
  assert.deepEqual(report.sections, [{ title: "What got done", lines: ["No tasks in November.", "1 new form reply on your websites."] }]);
  assert.equal(report.summary, "No tasks in November.");
});

test("monthly report: long requests are cut short and kept on one line", () => {
  const long = `Please   do\nthis ${"very ".repeat(40)}long thing`;
  const report = summarizeMonth({ ...busyMonth, tasks: [task({ request: long, cost_cents: 100, status: "failed" })] });
  const money = report.sections.find((s) => s.title === "Where the money went")!;
  assert.ok(money.lines[0].startsWith("$1.00: Please do this very"));
  assert.ok(money.lines[0].length <= 7 + 80);
  assert.ok(money.lines[0].endsWith("…"));
});

test("monthly report email: plain words, the month's sections, and how to turn it off", () => {
  const report = summarizeMonth(busyMonth);
  const email = monthlyReportEmail({ to: "e2e-owner@baba.test", heading: report.heading, preheader: report.summary, sections: report.sections, url: "https://baba.example/activity" });
  assert.equal(email.subject, "What Baba did in Acme: November 2026");
  assert.match(email.html, /Busiest helpers/);
  assert.match(email.html, /monthly report is on/);
  assert.doesNotMatch(email.html, /weekly digest/i);
  assert.match(email.text, /- Researcher: 3 tasks/);
  assert.match(email.text, /Turn this off in Settings → Notifications\./);
  // Request text is escaped in the HTML
  const html = monthlyReportEmail({ to: "x@baba.test", heading: "H", preheader: "p", sections: [{ title: "T", lines: ["<script>alert(1)</script>"] }], url: "https://baba.example" }).html;
  assert.doesNotMatch(html, /<script>alert/);
});

test("monthly report: switched on per person and workspace, sent once, and waits during maintenance", () => {
  const migration = read("supabase/migrations/20270108090000_monthly_reports.sql");
  assert.match(migration, /create table if not exists public\.monthly_reports/);
  assert.match(migration, /primary key \(user_id, workspace_id\)/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /private\.mfa_ok\(\)/);
  assert.match(migration, /revoke insert, update, delete, truncate on public\.monthly_reports from anon, authenticated;/);

  const server = read("src/lib/briefing/monthly.ts");
  assert.match(server, /if \(!isAdminConfigured\(\) \|\| \(await maintenanceOn\(\)\)\) return \{ sent: 0 \};/);
  // Claimed before sending, so two servers can't both send it
  assert.match(server, /\.update\(\{ last_month: month \}\)[\s\S]{0,300}\.or\(`last_month\.is\.null,last_month\.neq\.\$\{month\}`\)/);
  assert.ok(server.indexOf(".or(`last_month") < server.indexOf("sendMonthlyReport(row.user_id"), "claim comes before the send");
  // Viewers don't get it (it shows spending)
  assert.match(server, /member\.role === "viewer"/);

  const route = read("src/app/api/digest/route.ts");
  assert.match(route, /body\.kind === "monthly" \? "monthly_reports" : "weekly_digests"/);
  assert.match(route, /sendMonthlyReport\(ctx\.user\.id, ctx\.workspace\.id\)/);

  const scheduler = read("src/lib/workflows/scheduler.ts");
  assert.match(scheduler, /runDueMonthlyReports\(\)/);
  const cron = read("src/app/api/cron/briefings/route.ts");
  assert.match(cron, /runDueMonthlyReports\(\)/);

  const settings = read("src/app/(app)/(pages)/settings/page.tsx");
  assert.match(settings, /from\("monthly_reports"\)\.select\("enabled"\)/);
});
