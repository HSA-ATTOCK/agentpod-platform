/**
 * Makes a website form submission (an order, a booking, a message) easy to read, for the email and
 * the Websites page: friendly labels, the person's details first, order items one per line, totals last.
 * No "server-only": the Websites page and the unit tests use it too.
 */

export type SubmissionRow = {
  label: string;
  /** The value as one text (also used for copying). */
  value: string;
  /** Set when the value is a list (order items, one per line). */
  lines?: string[];
  /** How to contact the person from this value. */
  link?: { href: string; kind: "email" | "phone" };
  /** Totals are shown in bold. */
  emphasis?: boolean;
};

const CONTACT = /^(full[\s_-]?)?name$|^(customer|your|first|last)[\s_-]?name$|e-?mail|phone|mobile|whats\s?app|tel$/i;
const ITEMS = /^(order|items?|cart|products?|basket|dishes|order[\s_-]?items?|order[\s_-]?details?)$/i;
const MONEY = /total|subtotal|delivery|tax|fee|discount|tip|amount|price/i;

/** "customer_phone" / "customerPhone" -> "Customer phone" */
export function fieldLabel(key: string) {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

/** Order items sent as JSON (a list of items) turned into readable lines; null if it isn't that. */
function itemLines(value: string): string[] | null {
  const text = value.trim();
  if (!text.startsWith("[") && !text.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const lines = list.map((item) => {
    if (item === null || typeof item !== "object") return String(item);
    const o = item as Record<string, unknown>;
    const pick = (...keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null && v !== "");
    const name = pick("name", "title", "item", "product", "dish", "label") ?? JSON.stringify(o);
    const qty = pick("qty", "quantity", "count", "amount");
    const price = pick("total", "lineTotal", "line_total", "price");
    const extras = pick("options", "size", "notes", "variant");
    return `${qty !== undefined ? `${qty} x ` : ""}${name}${extras ? ` (${extras})` : ""}${price !== undefined ? ` - ${price}` : ""}`;
  });
  return lines.length ? lines : null;
}

function contactLink(key: string, value: string): SubmissionRow["link"] {
  const v = value.trim();
  if (/e-?mail/i.test(key) && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(v)) return { href: `mailto:${v}`, kind: "email" };
  if (/phone|mobile|whats\s?app|tel/i.test(key) && /^\+?[\d\s()-]{6,20}$/.test(v)) return { href: `tel:${v.replace(/[^\d+]/g, "")}`, kind: "phone" };
  return undefined;
}

/** The submission's fields in a readable order: the person, then the rest, then the order, then the totals. */
export function formatSubmission(data: Record<string, string>): SubmissionRow[] {
  const rows = Object.entries(data)
    .filter(([k, v]) => !k.startsWith("_") && typeof v === "string" && v.trim() !== "")
    .map(([key, value]) => {
      const isItems = ITEMS.test(key.trim());
      const lines = itemLines(value) ?? (value.includes("\n") ? value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : null);
      const row: SubmissionRow = { label: fieldLabel(key), value: lines ? lines.join("\n") : value };
      if (lines && (isItems || lines.length > 1)) row.lines = lines;
      const link = contactLink(key, value);
      if (link) row.link = link;
      if (/total/i.test(key) && !/sub/i.test(key)) row.emphasis = true;
      const rank = CONTACT.test(key.trim()) ? 0 : isItems ? 2 : MONEY.test(key) ? 3 + (row.emphasis ? 1 : 0) : 1;
      return { row, rank };
    });
  return rows.sort((a, b) => a.rank - b.rank).map((r) => r.row);
}

/** What kind of form it was: "order" -> "Order", "table_booking" -> "Table booking", "contact" -> "Message". */
export function submissionKind(formName: string) {
  const name = formName.trim().toLowerCase();
  return !name || name === "contact" || name === "form" ? "Message" : fieldLabel(formName);
}

/** "New order on Spice Route", "New message on Spice Route" */
export function submissionTitle(formName: string, siteName: string, reference?: string | null) {
  return `New ${submissionKind(formName).toLowerCase()}${reference ? ` #${reference}` : ""} on ${siteName}`;
}

/** The whole submission as plain text, one field per line and list items indented (bell menu, plain-text email). */
export function submissionText(rows: SubmissionRow[]) {
  return rows.map((r) => (r.lines ? `${r.label}:\n${r.lines.map((l) => `  • ${l}`).join("\n")}` : `${r.label}: ${r.value}`)).join("\n");
}

/**
 * Baba's own notes on a submission, kept in its data under names starting with "_" (visitors' fields
 * never do: those are form controls). _ref: the reference shown to the visitor; _done: when it was handled.
 */
export function submissionMeta(data: Record<string, string>) {
  return { reference: data._ref || null, doneAt: data._done || null };
}

/** The visitor's own fields only (without Baba's notes). */
export function visitorFields(data: Record<string, string>) {
  return Object.fromEntries(Object.entries(data).filter(([k]) => !k.startsWith("_")));
}

// No 0/O, 1/I/L: easy to read out on the phone
const REF_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A short reference like "K7Q2MX" for the visitor to quote ("your order number"). */
export function newReference(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return [...random(6)].map((b) => REF_LETTERS[b % REF_LETTERS.length]).join("");
}

/** True when two submissions have the same visitor fields (the same form sent twice). */
export function sameSubmission(a: Record<string, string>, b: Record<string, string>) {
  const x = visitorFields(a);
  const y = visitorFields(b);
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => x[k] === y[k]);
}
