/**
 * The look shared by every email Baba sends: its own emails (src/lib/email/templates.ts) and the
 * sign-up / password emails Supabase sends for it (scripts/auth-emails.ts). Tables and inline styles
 * only, so it shows the same in Gmail, Outlook and phone mail apps.
 */

import { serverOrigin } from "../origin";

/**
 * The Baba logo (public/icons/email-logo.png, made from src/app/icon.svg) on the site's public
 * address. Mail apps can only load it from a public https address, so on a local copy (localhost)
 * the email shows the plain "B" tile instead.
 */
function defaultLogoUrl() {
  const site = serverOrigin();
  return site.startsWith("https://") ? `${site}/icons/email-logo.png` : null;
}

export function escape(text: string) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export const ACCOUNT_FOOTER =
  "You're getting this email because of your Baba account. You can change which emails you get in Settings → Notifications.";

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** The text a big, easy-to-read code is shown in (sign-in and confirmation codes). */
export function codeBlock(code: string) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 24px"><tr><td style="background:#f4f4f5;border:1px solid #e4e4e7;border-radius:10px;padding:14px 22px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:26px;font-weight:700;letter-spacing:6px;color:#0a0a0a">${code}</td></tr></table>`;
}

/** Already-escaped HTML → its first ~140 characters of text (tags removed, no broken entity at the end). */
function firstWords(html: string) {
  const text = html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  return text.length > 140 ? `${text.slice(0, 140).replace(/&[^;\s]*$/, "")}…` : text;
}

export function layout({
  heading,
  paragraphs,
  extra = "",
  button,
  footer = ACCOUNT_FOOTER,
  preheader,
  logoUrl = defaultLogoUrl(),
  brandName,
}: {
  heading: string;
  /** Ready-made HTML, one per paragraph. */
  paragraphs: string[];
  /** Ready-made HTML (e.g. a table or a code) placed after the paragraphs. */
  extra?: string;
  button?: { label: string; url: string };
  footer?: string;
  /** The short preview line inboxes show next to the subject. Plain text. */
  preheader?: string;
  /** Where the logo image is; null shows a plain "B" tile. Defaults to the site's own copy. */
  logoUrl?: string | null;
  /**
   * Another business's name in place of Baba's logo and name (emails to a business's own customers, such as
   * booking confirmations). Plain text.
   */
  brandName?: string;
}) {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3f3f46">${p}</p>`).join("");
  const cta = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="background:#a3e635;border-radius:10px">
         <a href="${escape(button.url)}" style="display:inline-block;padding:13px 24px;font-size:15px;font-weight:600;color:#0a0a0a;text-decoration:none;border-radius:10px">${escape(button.label)}</a>
       </td></tr></table>
       <p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:#71717a">Button not working? Copy this link into your browser:<br><a href="${escape(button.url)}" style="color:#4d7c0f;word-break:break-all">${escape(button.url)}</a></p>`
    : "";
  // Without one, inboxes show the first words of the email (here: the first paragraph, not "Baba")
  const previewHtml = preheader !== undefined ? escape(preheader) : firstWords(paragraphs[0] ?? "");
  const preview = previewHtml
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${previewHtml}${"&#8203;&nbsp;".repeat(40)}</div>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${brandName ? escape(brandName) : "Baba"}</title></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:${FONT};-webkit-text-size-adjust:100%">${preview}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 12px"><tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px">
      <tr><td style="padding:0 4px 16px">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          ${
            brandName
              ? `<td style="font-size:18px;font-weight:700;color:#0a0a0a;font-family:${FONT}">${escape(brandName)}</td>`
              : `${
                  logoUrl
                    ? `<td style="width:32px;height:32px;vertical-align:middle"><img src="${escape(logoUrl)}" width="32" height="32" alt="" style="display:block;width:32px;height:32px;border:0;border-radius:9px"></td>`
                    : `<td style="width:32px;height:32px;background:#141f08;border-radius:9px;text-align:center;vertical-align:middle;font-size:17px;font-weight:800;color:#a3e635;font-family:${FONT}">B</td>`
                }
          <td style="padding-left:10px;font-size:18px;font-weight:700;color:#0a0a0a;font-family:${FONT}">Baba</td>`
          }
        </tr></table>
      </td></tr>
      <tr><td style="background:#ffffff;border:1px solid #e4e4e7;border-radius:16px;padding:32px">
        <h1 style="margin:0 0 16px;font-size:21px;line-height:1.3;font-weight:700;color:#0a0a0a">${heading}</h1>
        ${body}${extra}${cta}
      </td></tr>
      <tr><td style="padding:18px 8px 0">
        <p style="margin:0;font-size:12px;line-height:1.6;color:#a1a1aa">${footer}</p>
      </td></tr>
    </table>
  </td></tr></table></body></html>`;
}
