import "server-only";
import type { SubmissionRow } from "@/lib/sites/submission-format";
import type { Email } from "./mailer";

/** Simple, email-client-safe HTML layout (tables + inline styles), with a plain-text twin. */

function escape(text: string) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const ACCOUNT_FOOTER =
  "You're getting this email because of your Baba account. You can change which emails you get in Settings → Notifications.";

function layout({
  heading,
  paragraphs,
  extra = "",
  button,
  footer = ACCOUNT_FOOTER,
}: {
  heading: string;
  paragraphs: string[];
  /** Ready-made HTML (e.g. a table) placed after the paragraphs. */
  extra?: string;
  button?: { label: string; url: string };
  footer?: string;
}) {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3f3f46">${p}</p>`).join("");
  const cta = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="background:#a3e635;border-radius:10px">
         <a href="${escape(button.url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#0a0a0a;text-decoration:none">${escape(button.label)}</a>
       </td></tr></table>
       <p style="margin:0 0 16px;font-size:12px;color:#71717a">Or copy this link: <a href="${escape(button.url)}" style="color:#4d7c0f;word-break:break-all">${escape(button.url)}</a></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 12px"><tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px">
      <tr><td>
        <p style="margin:0 0 24px;font-size:18px;font-weight:700;color:#0a0a0a">Baba</p>
        <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#0a0a0a">${heading}</h1>
        ${body}${extra}${cta}
        <p style="margin:24px 0 0;font-size:12px;color:#a1a1aa">${footer}</p>
      </td></tr>
    </table>
  </td></tr></table></body></html>`;
}

const ROLE: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member", viewer: "Viewer" };

export function inviteEmail(input: { to: string; workspaceName: string; inviterName: string; role: string; url: string }): Email {
  const ws = escape(input.workspaceName);
  return {
    to: input.to,
    subject: `${input.inviterName} invited you to ${input.workspaceName} on Baba`,
    html: layout({
      heading: `Join ${ws} on Baba`,
      paragraphs: [
        `${escape(input.inviterName)} invited you to the <strong>${ws}</strong> workspace as ${ROLE[input.role] ?? input.role}.`,
        "Baba is an AI assistant that researches, writes reports, analyses data and gets work done for your team.",
        "Create your account with this email address and you'll join the workspace automatically. Already have an account? Sign in and accept the invite from the workspace menu.",
      ],
      button: { label: "Accept invite", url: input.url },
    }),
    text: `${input.inviterName} invited you to the ${input.workspaceName} workspace on Baba as ${ROLE[input.role] ?? input.role}.\n\nAccept: ${input.url}\n\nSign up with this email address and you'll join automatically. Already have an account? Sign in and accept the invite from the workspace menu.`,
  };
}

export type TaskEmailKind = "task_finished" | "task_failed" | "paused_at_cap" | "approval_needed";

const TASK_COPY: Record<TaskEmailKind, { subject: string; heading: string; line: string; button: string }> = {
  task_finished: { subject: "Baba finished your task", heading: "Your task is done", line: "Baba has finished working on:", button: "See the result" },
  task_failed: { subject: "Baba couldn't finish your task", heading: "Your task didn't finish", line: "Baba ran into a problem with:", button: "Open the task" },
  paused_at_cap: {
    subject: "Baba paused at your spending cap",
    heading: "Paused at your spending cap",
    line: "Baba reached the spending cap for this conversation while working on:",
    button: "Continue the task",
  },
  approval_needed: { subject: "Baba needs your approval", heading: "Your approval is needed", line: "Baba is waiting for your OK before continuing:", button: "Review and approve" },
};

export function taskEmail(input: { to: string; kind: TaskEmailKind; request: string; url: string; detail?: string }): Email {
  const copy = TASK_COPY[input.kind];
  const request = input.request.length > 300 ? `${input.request.slice(0, 299)}…` : input.request;
  return {
    to: input.to,
    subject: copy.subject,
    html: layout({
      heading: copy.heading,
      paragraphs: [
        copy.line,
        `<em style="color:#0a0a0a">&ldquo;${escape(request)}&rdquo;</em>`,
        ...(input.detail ? [escape(input.detail)] : []),
      ],
      button: { label: copy.button, url: input.url },
    }),
    text: `${copy.heading}\n\n${copy.line}\n"${request}"\n${input.detail ? `\n${input.detail}\n` : ""}\n${copy.button}: ${input.url}`,
  };
}

/** To platform administrators: someone new is waiting for approval. */
export function registrationRequestEmail(input: { to: string; name: string; email: string; url: string }): Email {
  return {
    to: input.to,
    subject: `New Baba registration: ${input.email}`,
    html: layout({
      heading: "A new account is waiting for approval",
      paragraphs: [
        `<strong>${escape(input.name)}</strong> (${escape(input.email)}) signed up and confirmed their email.`,
        "They can't use Baba until you approve the account.",
      ],
      button: { label: "Review registration", url: input.url },
    }),
    text: `${input.name} (${input.email}) signed up and is waiting for approval.\n\nReview: ${input.url}`,
  };
}

const DECISION_COPY = {
  approved: {
    subject: "Your Baba account is approved",
    heading: "You're in",
    line: "Your Baba account has been approved. You can now sign in and start giving Baba work.",
    button: "Open Baba",
  },
  rejected: {
    subject: "Your Baba registration",
    heading: "Your registration wasn't approved",
    line: "Thanks for your interest in Baba. We weren't able to approve your account at this time.",
    button: "Contact us",
  },
  suspended: {
    subject: "Your Baba account is suspended",
    heading: "Your account is suspended",
    line: "Your Baba account has been suspended, so you can't sign in to the workspace for now.",
    button: "Contact us",
  },
} as const;

/** To the person: the platform admin approved, rejected or suspended their account. */
export function accountDecisionEmail(input: {
  to: string;
  decision: keyof typeof DECISION_COPY;
  url: string;
  reason?: string | null;
}): Email {
  const copy = DECISION_COPY[input.decision];
  return {
    to: input.to,
    subject: copy.subject,
    html: layout({
      heading: copy.heading,
      paragraphs: [copy.line, ...(input.reason ? [`Note from the team: ${escape(input.reason)}`] : [])],
      button: { label: copy.button, url: input.url },
    }),
    text: `${copy.heading}\n\n${copy.line}${input.reason ? `\n\nNote from the team: ${input.reason}` : ""}\n\n${copy.button}: ${input.url}`,
  };
}

/** A message sent through the public website's contact form, to the team's inbox. */
export function contactEmail(input: { to: string; name: string; email: string; company?: string; message: string }): Email {
  const from = input.company ? `${input.name} (${input.company})` : input.name;
  const message = escape(input.message).replace(/\r?\n/g, "<br>");
  return {
    to: input.to,
    replyTo: input.email,
    subject: `Contact form: ${from}`.slice(0, 150),
    html: layout({
      heading: "New message from the website",
      paragraphs: [
        `<strong>Name:</strong> ${escape(input.name)}<br><strong>Email:</strong> ${escape(input.email)}${
          input.company ? `<br><strong>Company:</strong> ${escape(input.company)}` : ""
        }`,
        message,
      ],
      footer: "Sent from the contact form on the Baba website. Reply to this email to answer the sender.",
    }),
    text: `New message from the website\n\nName: ${input.name}\nEmail: ${input.email}${
      input.company ? `\nCompany: ${input.company}` : ""
    }\n\n${input.message}`,
  };
}

/** To workspace owners/admins: AI spend reached 80% or 100% of the monthly limit. */
export function spendAlertEmail(input: { to: string; workspaceName: string; percent: number; spent: string; limit: string; url: string }): Email {
  const full = input.percent >= 100;
  return {
    to: input.to,
    subject: full ? `${input.workspaceName} reached its monthly Baba limit` : `${input.workspaceName} has used ${input.percent}% of its monthly Baba limit`,
    html: layout({
      heading: full ? "Monthly spending limit reached" : "Heads-up: spending is getting close to the limit",
      paragraphs: [
        `<strong>${escape(input.workspaceName)}</strong> has spent ${escape(input.spent)} of its ${escape(input.limit)} monthly limit on Baba.`,
        full ? "New tasks are paused until next month, unless an owner or admin raises the limit." : "Tasks keep running until the limit is reached.",
      ],
      button: { label: "View usage", url: input.url },
    }),
    text: `${input.workspaceName} has spent ${input.spent} of its ${input.limit} monthly limit.${full ? " New tasks are paused until next month unless the limit is raised." : ""}\n\nView usage: ${input.url}`,
  };
}

/** A notification Baba sends to the person it's working for (notify_me tool). */
export function babaNoticeEmail(input: { to: string; title: string; message: string; url: string }): Email {
  return {
    to: input.to,
    subject: input.title.slice(0, 150),
    html: layout({
      heading: escape(input.title),
      paragraphs: [escape(input.message).replace(/\r?\n/g, "<br>")],
      button: { label: "Open in Baba", url: input.url },
    }),
    text: `${input.title}\n\n${input.message}\n\nOpen in Baba: ${input.url}`,
  };
}

/** A form sent on a website Baba built (an order, a booking, a message): every field as a readable table. */
export function formSubmissionEmail(input: { to: string; title: string; rows: SubmissionRow[]; text: string; url: string }): Email {
  const cell = "padding:6px 0;vertical-align:top;font-size:14px;line-height:1.5;border-bottom:1px solid #f4f4f5";
  const rows = input.rows
    .map((r) => {
      const value = r.lines
        ? r.lines.map((l) => `&bull; ${escape(l)}`).join("<br>")
        : r.link
          ? `<a href="${escape(r.link.href)}" style="color:#4d7c0f">${escape(r.value)}</a>`
          : escape(r.value).replace(/\r?\n/g, "<br>");
      const weight = r.emphasis ? "font-weight:700;color:#0a0a0a" : "color:#3f3f46";
      return `<tr><td style="${cell};width:35%;padding-right:12px;color:#71717a">${escape(r.label)}</td><td style="${cell};${weight};word-break:break-word">${value}</td></tr>`;
    })
    .join("");
  const table = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px">${rows}</table>`;
  return {
    to: input.to,
    subject: input.title.slice(0, 150),
    html: layout({ heading: escape(input.title), paragraphs: [], extra: table, button: { label: "Open in Baba", url: input.url } }),
    text: `${input.title}\n\n${input.text}\n\nOpen in Baba: ${input.url}`,
  };
}

/** The daily briefing: one heading per part, a short list under each. */
export function briefingEmail(input: { to: string; heading: string; sections: { title: string; lines: string[] }[]; url: string }): Email {
  const html = input.sections
    .map(
      (s) =>
        `<strong style="color:#0a0a0a">${escape(s.title)}</strong><br>${s.lines.map((l) => `&bull; ${escape(l)}`).join("<br>")}`,
    );
  return {
    to: input.to,
    subject: input.heading.slice(0, 150),
    html: layout({
      heading: escape(input.heading),
      paragraphs: html,
      button: { label: "Open Baba", url: input.url },
      footer: "You get this because the daily briefing is on. Turn it off in Baba → Settings → Notifications.",
    }),
    text: `${input.heading}\n\n${input.sections.map((s) => `${s.title}\n${s.lines.map((l) => `- ${l}`).join("\n")}`).join("\n\n")}\n\nOpen Baba: ${input.url}\n\nTurn this off in Settings → Notifications.`,
  };
}

/** An error report for the platform owner: what failed, where, for whom, and the stack trace. */
export function errorReportEmail(input: {
  to: string;
  subject: string;
  heading: string;
  summary: string;
  rows: { label: string; value: string }[];
  stack?: string;
  url?: string;
}): Email {
  const cell = "padding:6px 0;vertical-align:top;font-size:13px;line-height:1.5;border-bottom:1px solid #f4f4f5";
  const rows = input.rows
    .map(
      (r) =>
        `<tr><td style="${cell};width:30%;padding-right:12px;color:#71717a">${escape(r.label)}</td><td style="${cell};color:#0a0a0a;word-break:break-word">${escape(r.value).replace(/\r?\n/g, "<br>")}</td></tr>`,
    )
    .join("");
  const stack = input.stack
    ? `<p style="margin:16px 0 6px;font-size:13px;font-weight:600;color:#0a0a0a">Stack trace</p><pre style="margin:0;padding:12px;background:#f4f4f5;border-radius:8px;font-size:11px;line-height:1.45;color:#27272a;white-space:pre-wrap;word-break:break-word">${escape(input.stack)}</pre>`
    : "";
  const extra = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px">${rows}</table>${stack}`;
  return {
    to: input.to,
    subject: input.subject.replace(/[\r\n]+/g, " ").slice(0, 180),
    html: layout({
      heading: escape(input.heading),
      paragraphs: [escape(input.summary).replace(/\r?\n/g, "<br>")],
      extra,
      button: input.url ? { label: "Open the page", url: input.url } : undefined,
      footer: "Baba error report. Sent to ERROR_ALERT_EMAIL (or the Gmail account Baba sends from). Repeats of the same error are grouped: at most one email per error every 30 minutes, and 30 an hour in total.",
    }),
    text: `${input.heading}\n\n${input.summary}\n\n${input.rows.map((r) => `${r.label}: ${r.value}`).join("\n")}${input.stack ? `\n\nStack trace:\n${input.stack}` : ""}`,
  };
}
