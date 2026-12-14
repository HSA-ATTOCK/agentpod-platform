/**
 * Two-person approval (Settings → Workspace): risky steps need an OK from a second owner or admin,
 * not the person whose chat asked for them. Which steps are risky, kept apart so it can be tested.
 */

export const TWO_PERSON_KINDS = ["live", "remove", "bulk"] as const;
export type TwoPersonKind = (typeof TWO_PERSON_KINDS)[number];

/** An email or invite to this many people or more counts as sending to many. */
export const MANY_PEOPLE = 10;

const LIVE = new Set([
  "site_publish_production",
  "site_connect_domain",
  "vercel_add_domain",
  "vercel_add_path",
  "vercel_from_github",
  "cloudflare_deploy",
  "cloudflare_add_domain",
  "cloudflare_add_path",
  "hostinger_point_to_vercel",
  "hostinger_dns_update",
  "hostinger_restore_dns",
]);
const REMOVE = new Set(["vercel_remove_path", "cloudflare_remove_path", "n8n_delete", "business_profile_delete_reply"]);
const PUBLIC_POSTS = new Set(["social_post", "business_profile_create_post"]);
const EMAILS = new Set(["gmail_send", "outlook_send_mail"]);
const INVITES = new Set(["calendar_create_event", "outlook_create_event"]);

const EMAIL = /[^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+/g;

/** How many different email addresses a field holds (text with commas, semicolons or spaces, or a list). */
export function countPeople(value: unknown): number {
  const texts = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : typeof value === "string" ? [value] : [];
  const found = new Set<string>();
  for (const text of texts) for (const match of text.match(EMAIL) ?? []) found.add(match.toLowerCase());
  return found.size;
}

/** The kind of risk a step carries, or null for an ordinary step. */
export function twoPersonKind(name: string, input: Record<string, unknown>): TwoPersonKind | null {
  if (name === "vercel_deploy") return input.production === false ? null : "live";
  if (name === "site_schedule_update") return input.target === "live" ? "live" : null;
  if (LIVE.has(name)) return "live";
  if (REMOVE.has(name)) return "remove";
  if (PUBLIC_POSTS.has(name)) return "bulk";
  if (name === "heyreach_campaign_control") return input.action === "start" || input.action === "resume" ? "bulk" : null;
  if (name === "heyreach_leads") return input.action === "add_to_campaign" && Array.isArray(input.leads) && input.leads.length >= MANY_PEOPLE ? "bulk" : null;
  if (EMAILS.has(name)) return new Set([...emails(input.to), ...emails(input.cc), ...emails(input.bcc)]).size >= MANY_PEOPLE ? "bulk" : null;
  if (INVITES.has(name)) return countPeople(input.attendees) >= MANY_PEOPLE ? "bulk" : null;
  return null;
}

function emails(value: unknown) {
  const texts = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : typeof value === "string" ? [value] : [];
  return texts.flatMap((t) => (t.match(EMAIL) ?? []).map((m) => m.toLowerCase()));
}

/** The kinds a workspace chose, cleaned: only known ones, each once, always in the same order. */
export function readTwoPersonKinds(value: unknown): TwoPersonKind[] {
  if (!Array.isArray(value)) return [];
  return TWO_PERSON_KINDS.filter((kind) => value.includes(kind));
}

const REASONS: Record<TwoPersonKind, string> = {
  live: "Going live (live website, domain or DNS)",
  remove: "Removing something",
  bulk: "Sending to many people",
};
export const secondPersonReason = (kind: TwoPersonKind) => REASONS[kind];

/** The tick-boxes in Settings → Workspace. */
export const TWO_PERSON_CHOICES: { kind: TwoPersonKind; label: string; detail: string }[] = [
  { kind: "live", label: "Going live", detail: "Publishing a live website, connecting a domain, changing DNS, live deploys and scheduled live updates." },
  { kind: "remove", label: "Removing things", detail: "Taking a site off a path, deleting an n8n workflow or a Google review reply." },
  {
    kind: "bulk",
    label: "Sending to many people",
    detail: `Social and Google posts, starting a LinkedIn campaign, adding ${MANY_PEOPLE} or more leads, emails or invites to ${MANY_PEOPLE} or more people.`,
  },
];

/**
 * Whether this person may decide a step that needs a second person. Declining is always allowed
 * (it's safe); approving needs an owner or admin who isn't the person who asked. Returns the
 * reason they can't, or null.
 */
export function canDecideSecond(input: { allow: boolean; requestedBy: string | null; deciderId: string; deciderRole: string }) {
  if (!input.allow) return null;
  if (input.deciderRole !== "owner" && input.deciderRole !== "admin") return "This step needs a second OK from an owner or admin of the workspace. You can still decline it.";
  if (input.requestedBy && input.requestedBy === input.deciderId) return "This step needs a second person: another owner or admin has to approve it. You can still decline it.";
  return null;
}
