import "server-only";
import nodemailer, { type Transporter } from "nodemailer";

/**
 * Sends email through your Gmail account (SMTP) with Nodemailer.
 * Needs in .env.local:
 *   GMAIL_USER=you@gmail.com
 *   GMAIL_APP_PASSWORD=xxxx xxxx xxxx xxxx   (Google Account → Security → App passwords)
 * Optional: EMAIL_FROM_NAME (default "Baba").
 * When these aren't set, emails are skipped and the app keeps working.
 */

let transporter: Transporter | null = null;

export function isEmailConfigured() {
  return Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
}

function getTransporter() {
  transporter ??= nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: process.env.GMAIL_USER,
      // App passwords are shown with spaces; Gmail accepts them without
      pass: process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, ""),
    },
  });
  return transporter;
}

export type Email = {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** The sender's name shown in the inbox (default EMAIL_FROM_NAME or "Baba"); the address is always GMAIL_USER. */
  fromName?: string;
};

/** Sends one email. Returns false (and logs) instead of throwing, so a mail problem never breaks a page. */
export async function sendEmail(email: Email): Promise<boolean> {
  if (!isEmailConfigured()) return false;
  try {
    // No quotes or line breaks in a display name
    const name = email.fromName?.replace(/["\r\n<>]/g, "").trim().slice(0, 70) || process.env.EMAIL_FROM_NAME || "Baba";
    await getTransporter().sendMail({
      from: { name, address: process.env.GMAIL_USER! },
      to: email.to,
      replyTo: email.replyTo,
      subject: email.subject,
      html: email.html,
      text: email.text,
    });
    return true;
  } catch (error) {
    console.error("[email] sending failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

/** The app's public address for links in emails. */
export { publicOrigin as appOrigin } from "@/lib/origin";
