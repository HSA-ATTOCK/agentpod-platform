/**
 * Search for the Integrations page. Every card on the page (Google tools, the business apps,
 * hosting, the API-key services) is listed here with the words people might type for it, so
 * "host", "domain", "dns" or "deploy" find Vercel and Hostinger, "email" finds Gmail and
 * Microsoft 365, and a small typo ("vercell", "hubspt") still finds the right card.
 */

export type IntegrationCategory =
  | "email"
  | "communication"
  | "files"
  | "crm"
  | "finance"
  | "commerce"
  | "social"
  | "hosting"
  | "productivity"
  | "developer";

export const categoryLabels: Record<IntegrationCategory, string> = {
  email: "Email & calendar",
  communication: "Team chat",
  files: "Files",
  crm: "Sales & CRM",
  finance: "Finance",
  commerce: "Online shop",
  social: "Social media",
  hosting: "Websites & hosting",
  productivity: "Productivity",
  developer: "Developer",
};

export type SearchEntry = {
  /** The card's id on the page. */
  id: string;
  name: string;
  category: IntegrationCategory;
  /** Other words people might search for. */
  keywords: string[];
};

/** The business apps and hosting cards (the Google and API-key cards come from the catalog). */
export const pageEntries: SearchEntry[] = [
  { id: "slack", name: "Slack", category: "communication", keywords: ["chat", "messages", "channels", "team", "post"] },
  { id: "hubspot", name: "HubSpot", category: "crm", keywords: ["crm", "contacts", "deals", "sales", "leads", "pipeline", "marketing"] },
  {
    id: "microsoft",
    name: "Microsoft 365",
    category: "email",
    keywords: ["outlook", "office", "office 365", "o365", "email", "mail", "calendar", "exchange", "hotmail", "microsoft"],
  },
  { id: "quickbooks", name: "QuickBooks", category: "finance", keywords: ["accounting", "invoices", "bookkeeping", "finance", "reports", "intuit"] },
  { id: "xero", name: "Xero", category: "finance", keywords: ["accounting", "invoices", "bookkeeping", "finance", "reports"] },
  { id: "shopify", name: "Shopify", category: "commerce", keywords: ["shop", "store", "ecommerce", "e-commerce", "orders", "products", "inventory", "stock"] },
  {
    id: "meta",
    name: "Facebook and Instagram",
    category: "social",
    keywords: ["facebook", "instagram", "insta", "ig", "meta", "social", "social media", "post", "posts", "page", "schedule"],
  },
  {
    id: "whatsapp",
    name: "WhatsApp Business",
    category: "communication",
    keywords: ["whatsapp", "whats app", "wa", "messages", "messaging", "chat", "customers", "reply", "replies", "text", "sms", "meta", "business"],
  },
  { id: "linkedin", name: "LinkedIn", category: "social", keywords: ["linkedin", "social", "social media", "post", "posts", "company page", "schedule"] },
  {
    id: "github",
    name: "GitHub",
    category: "developer",
    keywords: ["github", "git", "code", "repository", "repositories", "repo", "push", "commit", "pull requests", "issues", "releases", "source", "deploy"],
  },
  {
    id: "vercel",
    name: "Vercel",
    category: "hosting",
    keywords: ["hosting", "host", "deploy", "deployment", "website", "web app", "site", "publish", "live", "domain", "nextjs", "next.js"],
  },
  {
    id: "hostinger",
    name: "Hostinger",
    category: "hosting",
    keywords: ["hosting", "host", "domain", "domains", "dns", "website", "site", "nameservers", "records"],
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    category: "hosting",
    keywords: ["hosting", "host", "deploy", "website", "site", "publish", "live", "domain", "domains", "dns", "nameservers", "workers", "pages", "cdn", "ssl"],
  },
  {
    id: "n8n",
    name: "n8n",
    category: "productivity",
    keywords: ["n8n", "automation", "automate", "workflow", "workflows", "zapier", "make", "integromat", "trigger", "webhook", "schedule", "nodes"],
  },
  {
    id: "heyreach",
    name: "HeyReach",
    category: "crm",
    keywords: ["linkedin", "outreach", "campaigns", "leads", "prospecting", "sales", "connection requests", "inbox", "messages", "lead generation", "cold outreach"],
  },
];

/** Lower case, no accents, only letters, digits and single spaces. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** How many single-letter changes (add, remove, swap, replace) turn a into b, stopping early above max. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prevPrev: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, prevPrev[j - 2] + 1);
      row.push(value);
      best = Math.min(best, value);
    }
    if (best > max) return max + 1;
    prevPrev = prev;
    prev = row;
  }
  return prev[b.length];
}

/** Typos allowed for a word of this length: none for short words, one for 4-6 letters, two after that. */
function allowedTypos(word: string): number {
  return word.length >= 7 ? 2 : word.length >= 4 ? 1 : 0;
}

/** "vercell" for "vercel", or "hubspt" for the start of "hubspot". */
function isTypoOf(typed: string, word: string): boolean {
  const max = allowedTypos(typed);
  if (max === 0) return false;
  return editDistance(typed, word, max) <= max || editDistance(typed, word.slice(0, typed.length), max) <= max;
}

/**
 * How well an entry matches the search (0 = not at all). Every typed word must match:
 * the start of a word in the name or keywords (best), or anywhere inside them. With
 * `typos`, a word with a small typo counts too.
 */
export function matchScore(entry: Pick<SearchEntry, "name" | "keywords">, query: string, typos = false): number {
  const words = normalise(query).split(" ").filter(Boolean);
  if (words.length === 0) return 1;
  const name = normalise(entry.name);
  const text = [name, ...entry.keywords.map(normalise)].join(" ");
  const vocabulary = [...new Set(text.split(" ").filter(Boolean))];
  let score = 0;
  for (const word of words) {
    if (name.split(" ").some((w) => w.startsWith(word))) score += 4;
    else if (vocabulary.some((w) => w.startsWith(word))) score += 3;
    else if (word.length >= 3 && text.includes(word)) score += 2;
    else if (typos && vocabulary.some((w) => isTypoOf(word, w))) score += 1;
    else return 0;
  }
  return score;
}

/**
 * The ids of the entries that match, best first. Typos are only forgiven when nothing matches
 * as typed, so "host" finds the hosting cards and not Slack ("post"), while "vercell" still finds Vercel.
 */
export function searchEntries(entries: SearchEntry[], query: string, category: IntegrationCategory | "all" = "all"): string[] {
  const inCategory = entries.filter((e) => category === "all" || e.category === category);
  const rank = (typos: boolean) =>
    inCategory
      .map((e) => ({ id: e.id, score: matchScore(e, query, typos) }))
      .filter((e) => e.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((e) => e.id);
  const exact = rank(false);
  return exact.length > 0 ? exact : rank(true);
}
