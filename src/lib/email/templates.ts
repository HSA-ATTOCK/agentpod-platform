import "server-only";
import type { SubmissionRow } from "@/lib/sites/submission-format";
import type { Email } from "./mailer";
import { escape, layout } from "./layout";

/** To someone who tried to use Baba during maintenance: it's working again. */
export function backOnlineEmail(input: { to: string; url: string }): Email {
  const line =
    "Earlier you tried to use Baba while we were doing maintenance. That's finished: Baba is working again, and your chats, files and settings are all still there.";
  return {
    to: input.to,
    subject: "Baba is back",
    html: layout({
      heading: "We're back",
      paragraphs: [line, "Thanks for your patience."],
      button: { label: "Open Baba", url: input.url },
      preheader: "Maintenance is finished. Baba is working again.",
      footer: "You're getting this one-time email because you tried to use Baba during maintenance.",
    }),
    text: `We're back\n\n${line}\n\nThanks for your patience.\n\nOpen Baba: ${input.url}`,
  };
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

/** To the platform administrators: someone asked for a new workspace. */
export function workspaceRequestEmail(input: { to: string; name: string; email: string; workspace: string; url: string }): Email {
  return {
    to: input.to,
    subject: `New workspace request: ${input.workspace}`.slice(0, 150),
    html: layout({
      heading: "A new workspace is waiting for approval",
      paragraphs: [
        `<strong>${escape(input.name)}</strong> (${escape(input.email)}) asked for a new workspace called <strong>${escape(input.workspace)}</strong>.`,
        "It's created as soon as you approve it.",
      ],
      button: { label: "Review request", url: input.url },
    }),
    text: `${input.name} (${input.email}) asked for a new workspace called "${input.workspace}".\n\nReview: ${input.url}`,
  };
}

/** To the person who asked: their new workspace was approved or declined. */
export function workspaceDecisionEmail(input: { to: string; workspace: string; approved: boolean; reason?: string | null; url: string }): Email {
  const heading = input.approved ? `${input.workspace} is ready` : "Your workspace request";
  const line = input.approved
    ? `Your new workspace <strong>${escape(input.workspace)}</strong> was approved. You're its owner: switch to it from the workspace menu at the top left.`
    : `Your request for a new workspace called <strong>${escape(input.workspace)}</strong> wasn't approved.`;
  return {
    to: input.to,
    subject: input.approved ? `Your new Baba workspace is ready: ${input.workspace}`.slice(0, 150) : "Your Baba workspace request",
    html: layout({
      heading,
      paragraphs: [line, ...(input.reason ? [`Note from the team: ${escape(input.reason)}`] : [])],
      button: { label: input.approved ? "Open the workspace" : "Open Baba", url: input.url },
    }),
    text: `${heading}\n\n${line.replace(/<[^>]+>/g, "")}${input.reason ? `\n\nNote from the team: ${input.reason}` : ""}\n\n${input.url}`,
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
  const half = input.percent === 50;
  const used = half ? "half" : `${input.percent}%`;
  return {
    to: input.to,
    subject: full ? `${input.workspaceName} reached its monthly Baba limit` : `${input.workspaceName} has used ${used} of its monthly Baba limit`,
    html: layout({
      heading: full ? "Monthly spending limit reached" : half ? "Heads-up: half of this month's limit is used" : "Heads-up: spending is getting close to the limit",
      paragraphs: [
        `<strong>${escape(input.workspaceName)}</strong> has spent ${escape(input.spent)} of its ${escape(input.limit)} monthly limit on Baba.`,
        full ? "New tasks are paused until next month, unless an owner or admin raises the limit." : "Tasks keep running until the limit is reached.",
      ],
      button: { label: "View usage", url: input.url },
    }),
    text: `${input.workspaceName} has spent ${input.spent} of its ${input.limit} monthly limit.${full ? " New tasks are paused until next month unless the limit is raised." : " Tasks keep running until the limit is reached."}\n\nView usage: ${input.url}`,
  };
}

/** To a workspace's owners and admins: the spending guard paused new work after an unusually expensive hour. */
export function spendGuardEmail(input: { to: string; workspaceName: string; spent: string; limit: string; url: string }): Email {
  return {
    to: input.to,
    subject: `${input.workspaceName}: Baba paused after an unusually expensive hour`.slice(0, 150),
    html: layout({
      heading: "Spending guard: new work paused",
      paragraphs: [
        `<strong>${escape(input.workspaceName)}</strong> spent ${escape(input.spent)} on AI in the last hour, more than its spending guard (${escape(input.limit)} an hour).`,
        "New tasks, workflows and custom agents are paused so a runaway task can't run up a big bill. If the spending was expected, press <strong>Resume</strong> in Settings → AI &amp; spending. Otherwise it carries on by itself once the last hour's spending drops.",
      ],
      button: { label: "Open AI & spending", url: input.url },
    }),
    text: `${input.workspaceName} spent ${input.spent} on AI in the last hour, more than its spending guard (${input.limit} an hour). New work is paused. If it was expected, press Resume in Settings → AI & spending; otherwise it carries on once the last hour's spending drops.\n\nOpen AI & spending: ${input.url}`,
  };
}

/** A password-reset link sent by a platform administrator (the link signs the person in once). */
export function adminPasswordResetEmail(input: { to: string; url: string }): Email {
  return {
    to: input.to,
    subject: "Reset your Baba password",
    html: layout({
      heading: "Reset your password",
      paragraphs: [
        "A Baba administrator sent you this link so you can choose a new password.",
        "The link works once and expires in an hour. If you didn't ask for this, you can ignore this email: your password stays the same.",
      ],
      button: { label: "Choose a new password", url: input.url },
    }),
    text: `A Baba administrator sent you this link so you can choose a new password:\n\n${input.url}\n\nThe link works once and expires in an hour. If you didn't ask for this, ignore this email: your password stays the same.`,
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

type ReportInput = {
  to: string;
  heading: string;
  preheader: string;
  sections: { title: string; lines: string[] }[];
  url: string;
};

/** The weekly digest (Monday morning): the week's tasks, spending and what's waiting. */
export function weeklyDigestEmail(input: ReportInput): Email {
  return sectionsEmail(input, "the weekly digest");
}

/** The monthly "what Baba did" report: same look as the weekly digest. */
export function monthlyReportEmail(input: ReportInput): Email {
  return sectionsEmail(input, "the monthly report");
}

function sectionsEmail(input: ReportInput, what: string): Email {
  const html = input.sections.map(
    (s) => `<strong style="color:#0a0a0a">${escape(s.title)}</strong><br>${s.lines.map((l) => `&bull; ${escape(l)}`).join("<br>")}`,
  );
  return {
    to: input.to,
    subject: input.heading.slice(0, 150),
    html: layout({
      heading: escape(input.heading),
      paragraphs: html,
      preheader: input.preheader,
      button: { label: "See all activity", url: input.url },
      footer: `You get this because ${what} is on. Turn it off in Baba → Settings → Notifications.`,
    }),
    text: `${input.heading}\n\n${input.sections.map((s) => `${s.title}\n${s.lines.map((l) => `- ${l}`).join("\n")}`).join("\n\n")}\n\nSee all activity: ${input.url}\n\nTurn this off in Settings → Notifications.`,
  };
}

/** To platform administrators every Monday: last week's errors, stuck chats, spending and new people (replaces an email per error). */
export function adminWeeklyEmail(input: { to: string; heading: string; preheader: string; sections: { title: string; lines: string[]; link: { label: string; url: string } }[]; url: string }): Email {
  const html = input.sections.map(
    (s) =>
      `<strong style="color:#0a0a0a">${escape(s.title)}</strong><br>${s.lines.map((l) => `&bull; ${escape(l)}`).join("<br>")}<br><a href="${escape(s.link.url)}" style="color:#2563eb">${escape(s.link.label)}</a>`,
  );
  return {
    to: input.to,
    subject: input.heading.slice(0, 150),
    html: layout({
      heading: escape(input.heading),
      paragraphs: html,
      preheader: input.preheader,
      button: { label: "Open Admin", url: input.url },
      footer: "You get this because you're a Baba platform administrator. Turn it off in Admin → System health.",
    }),
    text: `${input.heading}\n\n${input.sections.map((s) => `${s.title}\n${s.lines.map((l) => `- ${l}`).join("\n")}\n${s.link.label}: ${s.link.url}`).join("\n\n")}\n\nOpen Admin: ${input.url}\n\nTurn this off in Admin → System health.`,
  };
}

/** To a workspace's owners and admins: the weekly SEO watch (website problems and Google search numbers). */
export function seoWatchEmail(input: { to: string; heading: string; preheader: string; sections: { title: string; lines: string[]; link: { label: string; url: string } }[]; url: string }): Email {
  const html = input.sections.map(
    (s) =>
      `<strong style="color:#0a0a0a">${escape(s.title)}</strong><br>${s.lines.map((l) => `&bull; ${escape(l)}`).join("<br>")}<br><a href="${escape(s.link.url)}" style="color:#2563eb">${escape(s.link.label)}</a>`,
  );
  return {
    to: input.to,
    subject: input.heading.slice(0, 150),
    html: layout({
      heading: escape(input.heading),
      paragraphs: html,
      preheader: input.preheader,
      button: { label: "Open your websites", url: input.url },
      footer: "You get this because you're an owner or admin of this workspace. Turn it off on any website's page → SEO check.",
    }),
    text: `${input.heading}\n\n${input.sections.map((s) => `${s.title}\n${s.lines.map((l) => `- ${l}`).join("\n")}\n${s.link.label}: ${s.link.url}`).join("\n\n")}\n\nOpen your websites: ${input.url}\n\nTurn this off on any website's page → SEO check.`,
  };
}

/** To platform administrators: someone joined the waitlist on the home page. */
export function waitlistAdminEmail(input: { to: string; name: string; email: string; company: string; useCase: string; source: string; url: string }): Email {
  const who = input.name ? `${input.name} (${input.email})` : input.email;
  return {
    to: input.to,
    subject: `New on the Baba waitlist: ${input.email}`.slice(0, 150),
    html: layout({
      heading: "Someone joined the waitlist",
      paragraphs: [
        `<strong>${escape(who)}</strong>${input.company ? ` from ${escape(input.company)}` : ""} joined the waitlist${input.source ? ` (came from ${escape(input.source)})` : ""}.`,
        ...(input.useCase ? [`What they'd like Baba to do: “${escape(input.useCase)}”`] : []),
        "Invite them from Registrations when you're ready: they get a sign-up link and don't need approving again.",
      ],
      button: { label: "Open the waitlist", url: input.url },
    }),
    text: `${who}${input.company ? ` from ${input.company}` : ""} joined the waitlist.${input.useCase ? `\n\nWhat they'd like Baba to do: "${input.useCase}"` : ""}\n\nOpen the waitlist: ${input.url}`,
  };
}

/** To the person: they're on the waitlist. */
export function waitlistJoinedEmail(input: { to: string; name: string; url: string }): Email {
  return {
    to: input.to,
    subject: "You're on the Baba waitlist",
    html: layout({
      heading: "You're on the list",
      paragraphs: [
        `${input.name ? `Hi ${escape(input.name)}, thanks` : "Thanks"} for joining the Baba waitlist. We're letting people in a few at a time so everyone gets proper help getting started.`,
        "We'll email you a sign-up link as soon as there's a place for you. Meanwhile, you can look at the example projects to see what Baba does.",
        "If this wasn't you, ignore this email: nothing else happens.",
      ],
      button: { label: "See example projects", url: input.url },
    }),
    text: `Thanks for joining the Baba waitlist. We'll email you a sign-up link as soon as there's a place for you.\n\nSee example projects: ${input.url}\n\nIf this wasn't you, ignore this email.`,
  };
}

/** To the person: a place is ready, with their sign-up link. */
export function waitlistInviteEmail(input: { to: string; name: string; url: string }): Email {
  return {
    to: input.to,
    subject: "Your place on Baba is ready",
    html: layout({
      heading: "Your place on Baba is ready",
      paragraphs: [
        `${input.name ? `Hi ${escape(input.name)}, you're` : "You're"} in. Create your account with this email address (${escape(input.to)}) and you can start straight away: no further approval needed.`,
        "Tip: start with one of the example projects, or just describe a task in plain English.",
      ],
      button: { label: "Create my account", url: input.url },
    }),
    text: `You're in. Create your account with this email address (${input.to}) and you can start straight away.\n\nCreate my account: ${input.url}`,
  };
}

/** A table of label/value rows for booking emails (values are plain text). */
function detailTable(rows: [string, string][]) {
  const cell = "padding:6px 0;vertical-align:top;font-size:14px;line-height:1.5;border-bottom:1px solid #f4f4f5";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px">${rows
    .map(([label, value]) => `<tr><td style="${cell};width:35%;padding-right:12px;color:#71717a">${escape(label)}</td><td style="${cell};color:#0a0a0a;font-weight:600;word-break:break-word">${escape(value)}</td></tr>`)
    .join("")}</table>`;
}

type BookingEmailInput = { to: string; business: string; service: string; when: string; reference: string; contactPhone: string | null };

/** To a business's customer: their booking is confirmed, with a link to cancel. Shows the business's name, not Baba's. */
export function bookingConfirmationEmail(input: BookingEmailInput & { note: string | null; cancelUrl: string }): Email {
  const call = input.contactPhone ? ` or call ${input.contactPhone}` : "";
  return {
    to: input.to,
    subject: `Booking confirmed: ${input.service} at ${input.business}, ${input.when}`.slice(0, 150),
    fromName: input.business,
    html: layout({
      brandName: input.business,
      heading: "You're booked in",
      paragraphs: [`Your booking with <strong>${escape(input.business)}</strong> is confirmed.`],
      extra:
        detailTable([
          ["What", input.service],
          ["When", input.when],
          ["Reference", input.reference],
        ]) +
        (input.note ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3f3f46">${escape(input.note).replace(/\r?\n/g, "<br>")}</p>` : "") +
        `<p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#71717a">Can't make it? <a href="${escape(input.cancelUrl)}" style="color:#4d7c0f">Cancel this booking</a>${escape(call)}.</p>`,
      footer: `You're getting this email because you booked with ${escape(input.business)} online. Bookings are handled by Baba.`,
      preheader: `${input.service}, ${input.when}. Reference ${input.reference}.`,
    }),
    text: [
      `Your booking with ${input.business} is confirmed.`,
      "",
      `What: ${input.service}`,
      `When: ${input.when}`,
      `Reference: ${input.reference}`,
      ...(input.note ? ["", input.note] : []),
      "",
      `Can't make it? Cancel here: ${input.cancelUrl}${call}`,
    ].join("\n"),
  };
}

/** To a business's customer: their booking was cancelled (by them, or by the business with its reason). */
export function bookingCancelledEmail(input: BookingEmailInput & { byBusiness: boolean; reason: string | null; bookUrl: string }): Email {
  const who = input.byBusiness ? `${input.business} had to cancel your booking.` : `Your booking with ${input.business} is cancelled, as you asked.`;
  const again = input.byBusiness ? "Sorry for the trouble. You can pick another time here:" : "If you'd like another time, you can book again here:";
  return {
    to: input.to,
    subject: `Booking cancelled: ${input.service} at ${input.business}, ${input.when}`.slice(0, 150),
    fromName: input.business,
    html: layout({
      brandName: input.business,
      heading: "Booking cancelled",
      paragraphs: [escape(who), ...(input.reason ? [`<em>&ldquo;${escape(input.reason)}&rdquo;</em>`] : [])],
      extra:
        detailTable([
          ["What", input.service],
          ["When", input.when],
          ["Reference", input.reference],
        ]) + `<p style="margin:0 0 8px;font-size:14px;line-height:1.6;color:#3f3f46">${escape(again)} <a href="${escape(input.bookUrl)}" style="color:#4d7c0f">book again</a>${input.contactPhone ? `, or call ${escape(input.contactPhone)}` : ""}.</p>`,
      footer: `You're getting this email because you booked with ${escape(input.business)} online. Bookings are handled by Baba.`,
    }),
    text: [
      who,
      ...(input.reason ? ["", `"${input.reason}"`] : []),
      "",
      `What: ${input.service}`,
      `When: ${input.when}`,
      `Reference: ${input.reference}`,
      "",
      `${again} ${input.bookUrl}${input.contactPhone ? ` (or call ${input.contactPhone})` : ""}`,
    ].join("\n"),
  };
}
