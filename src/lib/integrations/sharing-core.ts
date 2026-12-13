/**
 * Sharing a connection with another workspace, by its owner's email (rules shared by the server and
 * the Integrations page). A share is a live link: the key or login stays with the workspace that
 * shared it, and the other workspace can read with it, or read and change, as the share allows.
 */

export type ShareAccess = "read" | "write";
export type ConnectionUse = "read" | "write";

/** Kinds of connection that can be shared. Setup apps (Client ID + secret) and WhatsApp (its messages come in to one workspace) can't. */
const NAMES: Record<string, string> = {
  google: "Google",
  slack: "Slack",
  hubspot: "HubSpot",
  microsoft: "Microsoft 365",
  quickbooks: "QuickBooks",
  xero: "Xero",
  shopify: "Shopify",
  meta: "Facebook and Instagram",
  linkedin: "LinkedIn",
  vercel: "Vercel",
  cloudflare: "Cloudflare",
  hostinger: "Hostinger",
  heyreach: "HeyReach",
  heyreach_org: "HeyReach agency",
  api_key: "API key",
  database: "database",
};

export function isShareable(row: { provider: string; shared_from: string | null }) {
  return row.shared_from === null && Object.prototype.hasOwnProperty.call(NAMES, row.provider);
}

/** What a connection is called on the page: "Google (a@gmail.com)", "Stripe (API key)", "Vercel". */
export function connectionName(row: { provider: string; label: string | null; account_email: string | null }) {
  const name = NAMES[row.provider] ?? row.provider;
  const detail = (row.account_email || row.label || "").trim();
  if (row.provider === "api_key" || row.provider === "database") return detail ? `${detail} (${name})` : name;
  return detail && detail.toLowerCase() !== name.toLowerCase() ? `${name} (${detail})` : name;
}

/** Can a connection shared with `access` be used for this? A read-only share never makes changes. */
export const mayUse = (access: ShareAccess, use: ConnectionUse) => access === "write" || use === "read";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The share form, checked. Returns the problem as text if it isn't right. */
export function parseShareInput(body: unknown): { integrationId: string; email: string; access: ShareAccess } | string {
  if (!body || typeof body !== "object") return "Choose a connection and type the other workspace owner's email.";
  const b = body as Record<string, unknown>;
  const integrationId = typeof b.integrationId === "string" ? b.integrationId.trim() : "";
  if (!UUID.test(integrationId)) return "Choose the connection to share.";
  const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 320) return "Type the email address of the other workspace's owner.";
  const access = b.access === undefined ? "read" : b.access;
  if (access !== "read" && access !== "write") return "Choose Read only or Read and change.";
  return { integrationId, email, access };
}

export const accessLabel = (access: ShareAccess) => (access === "write" ? "Read and change" : "Read only");
