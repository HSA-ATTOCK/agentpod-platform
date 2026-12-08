/**
 * Supabase sends Baba's sign-up, password-reset, email-change and security emails itself. This builds
 * them in Baba's own email design (src/lib/email/layout.ts) and, with --upload, saves them to the
 * Supabase project.
 *
 *   npm run auth-emails                 writes the emails to supabase/templates/ (to look at or paste by hand)
 *   npm run auth-emails -- --upload     also saves them to Supabase (needs SUPABASE_ACCESS_TOKEN)
 *
 * SUPABASE_ACCESS_TOKEN is a personal access token from https://supabase.com/dashboard/account/tokens.
 * Type it into your own terminal only (see docs/DEPLOYMENT_GUIDE.md); this script never prints it.
 * The project is read from NEXT_PUBLIC_SUPABASE_URL (or .env.local), or SUPABASE_PROJECT_REF.
 *
 * Supabase fills in the {{ .Something }} parts when it sends each email.
 */
import fs from "node:fs";
import path from "node:path";
import { codeBlock, layout } from "../src/lib/email/layout";

const AUTH_FOOTER = "You're getting this email because this address was used on Baba. If it wasn't you, you can ignore it: nothing changes unless you press the button.";
const SECURITY_FOOTER = "Baba sends this whenever something important about your account's security changes, so you always know.";
const NOT_YOU = `Wasn't you? <a href="{{ .SiteURL }}/forgot-password" style="color:#4d7c0f">Reset your password</a> straight away and turn on two-step verification in your Profile.`;

// Supabase fills in its Site URL (your app's public address) when it sends the email
const LOGO = "{{ .SiteURL }}/icons/email-logo.png";

type Template = { key: string; label: string; subject: string; html: string; notification?: boolean };

const templates: Template[] = [
  {
    key: "confirmation",
    label: "Confirm sign up",
    subject: "Confirm your email for Baba",
    html: layout({
      logoUrl: LOGO,
      heading: "Confirm your email address",
      preheader: "One click and your Baba account is ready.",
      paragraphs: [
        "Thanks for signing up for Baba. Press the button below to confirm <strong>{{ .Email }}</strong> and finish creating your account.",
        "The link can only be used once. If it has expired, sign in and Baba will offer to send a new one.",
      ],
      button: { label: "Confirm email address", url: "{{ .ConfirmationURL }}" },
      footer: AUTH_FOOTER,
    }),
  },
  {
    key: "recovery",
    label: "Reset password",
    subject: "Reset your Baba password",
    html: layout({
      logoUrl: LOGO,
      heading: "Reset your password",
      preheader: "Choose a new password for your Baba account.",
      paragraphs: [
        "We got a request to reset the password for <strong>{{ .Email }}</strong>. Press the button to choose a new one.",
        "The link can only be used once. If you didn't ask for this, you can ignore this email: your password stays the same.",
      ],
      button: { label: "Choose a new password", url: "{{ .ConfirmationURL }}" },
      footer: AUTH_FOOTER,
    }),
  },
  {
    key: "magic_link",
    label: "Magic link",
    subject: "Your Baba sign-in link",
    html: layout({
      logoUrl: LOGO,
      heading: "Sign in to Baba",
      preheader: "Your sign-in link and code.",
      paragraphs: ["Press the button to sign in as <strong>{{ .Email }}</strong>. Or enter this code:"],
      extra: codeBlock("{{ .Token }}"),
      button: { label: "Sign in", url: "{{ .ConfirmationURL }}" },
      footer: AUTH_FOOTER,
    }),
  },
  {
    key: "email_change",
    label: "Change email address",
    subject: "Confirm your new email for Baba",
    html: layout({
      logoUrl: LOGO,
      heading: "Confirm your new email address",
      preheader: "Confirm the change to your Baba sign-in email.",
      paragraphs: [
        "You asked to change your Baba sign-in email from <strong>{{ .Email }}</strong> to <strong>{{ .NewEmail }}</strong>.",
        "Press the button to confirm. Until you do, you keep signing in with your current email.",
      ],
      button: { label: "Confirm new email", url: "{{ .ConfirmationURL }}" },
      footer: AUTH_FOOTER,
    }),
  },
  {
    key: "invite",
    label: "Invite user",
    subject: "You're invited to Baba",
    html: layout({
      logoUrl: LOGO,
      heading: "You're invited to Baba",
      preheader: "Accept your invite and set up your account.",
      paragraphs: [
        "You've been invited to create a Baba account with <strong>{{ .Email }}</strong>.",
        "Baba is an AI assistant that researches, writes reports, analyses data and gets work done for your team.",
      ],
      button: { label: "Accept invite", url: "{{ .ConfirmationURL }}" },
      footer: AUTH_FOOTER,
    }),
  },
  {
    key: "reauthentication",
    label: "Reauthentication",
    subject: "Your Baba confirmation code",
    html: layout({
      logoUrl: LOGO,
      heading: "Confirm it's you",
      preheader: "Your Baba confirmation code.",
      paragraphs: ["Enter this code in Baba to confirm the change you're making:"],
      extra: codeBlock("{{ .Token }}"),
      footer: AUTH_FOOTER,
    }),
  },
  // Security notifications (sent after the change has happened)
  {
    key: "password_changed_notification",
    label: "Password changed",
    notification: true,
    subject: "Your Baba password was changed",
    html: layout({
      logoUrl: LOGO,
      heading: "Your password was changed",
      preheader: "The password for your Baba account was just changed.",
      paragraphs: ["The password for <strong>{{ .Email }}</strong> was just changed. If that was you, there's nothing else to do.", NOT_YOU],
      footer: SECURITY_FOOTER,
    }),
  },
  {
    key: "email_changed_notification",
    label: "Email address changed",
    notification: true,
    subject: "Your Baba sign-in email was changed",
    html: layout({
      logoUrl: LOGO,
      heading: "Your sign-in email was changed",
      preheader: "Your Baba sign-in email was changed.",
      paragraphs: ["Your Baba sign-in email was changed from <strong>{{ .OldEmail }}</strong> to <strong>{{ .Email }}</strong>.", NOT_YOU],
      footer: SECURITY_FOOTER,
    }),
  },
  {
    key: "mfa_factor_enrolled_notification",
    label: "Two-step verification added",
    notification: true,
    subject: "Two-step verification is on for Baba",
    html: layout({
      logoUrl: LOGO,
      heading: "Two-step verification is on",
      preheader: "Your Baba account is now better protected.",
      paragraphs: ["Two-step verification was turned on for <strong>{{ .Email }}</strong>. You'll now need a code from your authenticator app when you sign in.", NOT_YOU],
      footer: SECURITY_FOOTER,
    }),
  },
  {
    key: "mfa_factor_unenrolled_notification",
    label: "Two-step verification removed",
    notification: true,
    subject: "Two-step verification was turned off for Baba",
    html: layout({
      logoUrl: LOGO,
      heading: "Two-step verification was turned off",
      preheader: "Two-step verification was removed from your Baba account.",
      paragraphs: ["Two-step verification was turned off for <strong>{{ .Email }}</strong>.", NOT_YOU],
      footer: SECURITY_FOOTER,
    }),
  },
  {
    key: "identity_linked_notification",
    label: "Sign-in method linked",
    notification: true,
    subject: "A new sign-in method was added to Baba",
    html: layout({
      logoUrl: LOGO,
      heading: "A new sign-in method was added",
      preheader: "A new way to sign in was added to your Baba account.",
      paragraphs: ["<strong>{{ .Provider }}</strong> can now be used to sign in to <strong>{{ .Email }}</strong>.", NOT_YOU],
      footer: SECURITY_FOOTER,
    }),
  },
  {
    key: "identity_unlinked_notification",
    label: "Sign-in method removed",
    notification: true,
    subject: "A sign-in method was removed from Baba",
    html: layout({
      logoUrl: LOGO,
      heading: "A sign-in method was removed",
      preheader: "A way to sign in was removed from your Baba account.",
      paragraphs: ["<strong>{{ .Provider }}</strong> can no longer be used to sign in to <strong>{{ .Email }}</strong>.", NOT_YOU],
      footer: SECURITY_FOOTER,
    }),
  },
];

/** Settings for the Supabase Management API (PATCH /v1/projects/{ref}/config/auth). */
function authConfig() {
  const config: Record<string, string | boolean> = {};
  for (const t of templates) {
    config[`mailer_subjects_${t.key}`] = t.subject;
    config[`mailer_templates_${t.key}_content`] = t.html;
    if (t.notification) config[`mailer_notifications_${t.key.replace(/_notification$/, "")}_enabled`] = true;
  }
  return config;
}

function projectRef() {
  if (process.env.SUPABASE_PROJECT_REF) return process.env.SUPABASE_PROJECT_REF;
  let url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url && fs.existsSync(".env.local")) url = /^NEXT_PUBLIC_SUPABASE_URL=(.*)$/m.exec(fs.readFileSync(".env.local", "utf8"))?.[1]?.trim();
  return url ? /^https:\/\/([a-z0-9]+)\.supabase\.co/.exec(url.replace(/^["']|["']$/g, ""))?.[1] : undefined;
}

async function main() {
  const dir = path.join("supabase", "templates");
  fs.mkdirSync(dir, { recursive: true });
  for (const t of templates) fs.writeFileSync(path.join(dir, `${t.key}.html`), t.html);
  fs.writeFileSync(
    path.join(dir, "README.md"),
    `# Supabase email templates\n\nMade by \`npm run auth-emails\` from \`scripts/auth-emails.ts\`. Don't edit these files by hand: change the script and run it again.\n\n| Supabase template | Subject | File |\n|---|---|---|\n${templates.map((t) => `| ${t.label} | ${t.subject} | \`${t.key}.html\` |`).join("\n")}\n`,
  );
  console.log(`Wrote ${templates.length} emails to ${dir}/`);

  if (!process.argv.includes("--upload")) {
    console.log("To save them to Supabase, run again with --upload (see docs/DEPLOYMENT_GUIDE.md).");
    return;
  }
  const token = process.env.SUPABASE_ACCESS_TOKEN?.trim();
  const ref = projectRef();
  if (!token) throw new Error("SUPABASE_ACCESS_TOKEN isn't set. See docs/DEPLOYMENT_GUIDE.md → Sign-up emails.");
  if (!ref) throw new Error("Couldn't tell which Supabase project to use. Set SUPABASE_PROJECT_REF (the part before .supabase.co).");
  console.log(`Saving to Supabase project ${ref}…`);
  const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/config/auth`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(authConfig()),
  });
  if (!response.ok) {
    const text = (await response.text()).slice(0, 500);
    throw new Error(`Supabase said ${response.status}: ${text}${response.status === 401 ? "\nThe access token is wrong or expired: make a new one." : ""}`);
  }
  console.log("Done. Supabase now sends Baba's sign-up, password and security emails in Baba's design.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
