/**
 * Domain email records (pure): reads a domain's MX, SPF, DKIM and DMARC records and says in plain
 * words what's wrong and the exact record to add. The DNS lookups are in email-records-server.ts.
 */

export type EmailProvider = { id: string; name: string; mx: RegExp; spf: string; dkimSelectors: string[]; dkimHelp: string };

export const PROVIDERS: EmailProvider[] = [
  {
    id: "google",
    name: "Google Workspace",
    mx: /(^|\.)(google\.com|googlemail\.com)$/,
    spf: "include:_spf.google.com",
    dkimSelectors: ["google"],
    dkimHelp: "Turn it on in Google Admin → Apps → Google Workspace → Gmail → Authenticate email, add the TXT record it shows (name google._domainkey), then press Start authentication.",
  },
  {
    id: "microsoft",
    name: "Microsoft 365",
    mx: /\.mail\.protection\.outlook\.com$/,
    spf: "include:spf.protection.outlook.com",
    dkimSelectors: ["selector1", "selector2"],
    dkimHelp: "Turn it on in the Microsoft Defender portal → Email & collaboration → Policies → Email authentication settings → DKIM: add the two CNAME records it shows (selector1._domainkey and selector2._domainkey), then switch DKIM on.",
  },
  {
    id: "zoho",
    name: "Zoho Mail",
    mx: /(^|\.)zoho\.(com|eu|in|com\.au|jp|com\.cn)$|(^|\.)zohomail\.(com|eu)$/,
    spf: "include:zohomail.com",
    dkimSelectors: ["zmail", "zoho", "default"],
    dkimHelp: "Turn it on in the Zoho Mail Admin Console → Domains → your domain → Email configuration → DKIM: add a selector, add the TXT record it shows, then press Verify.",
  },
  {
    id: "hostinger",
    name: "Hostinger Email",
    mx: /(^|\.)hostinger\.com$/,
    spf: "include:_spf.mail.hostinger.com",
    dkimSelectors: ["hostingermail1", "hostingermail2", "hostingermail3"],
    dkimHelp: "In Hostinger's Email → DNS settings (or Email configuration), copy the DKIM records it shows into your DNS.",
  },
  {
    id: "fastmail",
    name: "Fastmail",
    mx: /(^|\.)messagingengine\.com$/,
    spf: "include:spf.messagingengine.com",
    dkimSelectors: ["fm1", "fm2", "fm3"],
    dkimHelp: "In Fastmail → Settings → Domains → your domain, add the three DKIM CNAME records it shows (fm1, fm2 and fm3._domainkey).",
  },
  {
    id: "proton",
    name: "Proton Mail",
    mx: /(^|\.)protonmail\.ch$/,
    spf: "include:_spf.protonmail.ch",
    dkimSelectors: ["protonmail", "protonmail2", "protonmail3"],
    dkimHelp: "In Proton Mail → Settings → Domain names → your domain → DKIM, add the three CNAME records it shows.",
  },
  {
    id: "privateemail",
    name: "Namecheap Private Email",
    mx: /(^|\.)privateemail\.com$/,
    spf: "include:spf.privateemail.com",
    dkimSelectors: ["default"],
    dkimHelp: "In Namecheap → Private Email → your domain, copy the DKIM record it shows into your DNS.",
  },
];

/** Selectors tried when the provider isn't known (a few common ones). */
export const COMMON_SELECTORS = ["default", "selector1", "google", "k1", "s1", "dkim", "mail"];

const host = (name: string) => name.trim().toLowerCase().replace(/\.$/, "");

export function detectProvider(mx: string[]): EmailProvider | null {
  for (const record of mx) {
    const found = PROVIDERS.find((p) => p.mx.test(host(record)));
    if (found) return found;
  }
  return null;
}

/** What the DNS lookups found. mx null = the lookup failed (not the same as "no records"). */
export type DnsFacts = {
  domain: string;
  mx: string[] | null;
  txt: string[];
  dmarc: string[];
  dkim: { selector: string; txt: string[] }[];
  spfLookups: number | null;
};

export type Fix = { type: "TXT"; name: string; value: string; replaces?: true };
export type Check = { name: "Receiving email (MX)" | "SPF" | "DKIM" | "DMARC"; status: "ok" | "warn" | "bad"; summary: string; fix?: Fix };
export type EmailRecordsResult = { provider: string | null; checks: Check[] };

const isSpf = (t: string) => /^v=spf1(\s|$)/i.test(t.trim());
const terms = (record: string) => record.trim().split(/\s+/).slice(1);
const isAll = (t: string) => /^[+?~-]?all$/i.test(t);

/** Counts the DNS lookups an SPF check makes (include, a, mx, ptr, exists, redirect), following includes. Stops past 10. */
export async function spfLookupCount(domain: string, txt: (name: string) => Promise<string[]>, state = { count: 0, seen: 0 }): Promise<number> {
  if (++state.seen > 30) return state.count;
  const record = (await txt(domain)).find(isSpf);
  if (!record) return state.count;
  for (const term of terms(record)) {
    const t = term.replace(/^[+?~-]/, "").toLowerCase();
    const include = /^include:(.+)$/.exec(t) ?? /^redirect=(.+)$/.exec(t);
    if (include) {
      state.count++;
      await spfLookupCount(include[1], txt, state);
    } else if (/^(a|mx|ptr|exists)([:/]|$)/.test(t)) state.count++;
    if (state.count > 10) break;
  }
  return state.count;
}

function spfCheck(f: DnsFacts, provider: EmailProvider | null, noEmail: boolean): Check {
  const spfs = f.txt.filter(isSpf);
  const need = provider?.spf;
  if (!spfs.length) {
    if (noEmail) return { name: "SPF", status: "warn", summary: "No SPF record. This domain doesn't seem to send email, so tell everyone that nothing may send as it.", fix: { type: "TXT", name: "@", value: "v=spf1 -all" } };
    return {
      name: "SPF",
      status: "bad",
      summary: `No SPF record: other mail servers can't tell which servers may send email for ${f.domain}, so your emails are more likely to land in spam.${provider ? "" : " Ask your email provider for their SPF \"include\" and add it."}`,
      fix: { type: "TXT", name: "@", value: need ? `v=spf1 ${need} ~all` : "v=spf1 mx ~all" },
    };
  }
  if (spfs.length > 1) {
    const merged = [...new Set(spfs.flatMap((r) => terms(r).filter((t) => !isAll(t))))];
    if (need && !merged.some((t) => t.toLowerCase() === need)) merged.push(need);
    return {
      name: "SPF",
      status: "bad",
      summary: `There are ${spfs.length} SPF records. Only one is allowed, so mail servers ignore them all. Replace them with one record that lists every sender.`,
      fix: { type: "TXT", name: "@", value: `v=spf1 ${merged.join(" ")} ~all`, replaces: true },
    };
  }
  const record = spfs[0].trim().replace(/\s+/g, " ");
  const parts = terms(record);
  const all = parts.find(isAll);
  if (all && /^\+?all$/i.test(all)) {
    return { name: "SPF", status: "bad", summary: `The SPF record ends with "${all}", which lets anyone in the world send email as ${f.domain}.`, fix: { type: "TXT", name: "@", value: record.replace(/\s\+?all$/i, " ~all"), replaces: true } };
  }
  if (!all) return { name: "SPF", status: "warn", summary: "The SPF record doesn't end with ~all or -all, so it doesn't say what to do with email from other servers.", fix: { type: "TXT", name: "@", value: `${record} ~all`, replaces: true } };
  if (need && !parts.some((t) => t.toLowerCase() === need)) {
    const value = record.replace(new RegExp(`\\s${all.replace(/[?+]/g, "\\$&")}$`), ` ${need} ${all}`);
    return { name: "SPF", status: "warn", summary: `The SPF record doesn't include ${provider!.name}, which receives this domain's email, so email sent through it may fail the check.`, fix: { type: "TXT", name: "@", value, replaces: true } };
  }
  if (f.spfLookups !== null && f.spfLookups > 10) {
    return { name: "SPF", status: "bad", summary: `The SPF record needs ${f.spfLookups} DNS lookups; the limit is 10, so the check fails. Remove "include:" entries for services you no longer send with.` };
  }
  if (/^\?all$/i.test(all)) return { name: "SPF", status: "warn", summary: 'The SPF record ends with "?all" (no opinion). "~all" asks mail servers to treat other senders as suspicious.', fix: { type: "TXT", name: "@", value: record.replace(/\s\?all$/i, " ~all"), replaces: true } };
  return { name: "SPF", status: "ok", summary: `SPF is set up (ends with ${all}${f.spfLookups !== null ? `, ${f.spfLookups} of 10 lookups` : ""}).` };
}

function dkimCheck(f: DnsFacts, provider: EmailProvider | null): Check {
  const withKey = f.dkim.filter((d) => d.txt.some((t) => /(^|;)\s*p=[A-Za-z0-9+/=]{20,}/.test(t)));
  if (withKey.length) return { name: "DKIM", status: "ok", summary: `DKIM is set up (key found under ${withKey.map((d) => d.selector).join(", ")}).` };
  const revoked = f.dkim.find((d) => d.txt.some((t) => /(^|;)\s*p=\s*(;|$)/.test(t)));
  if (revoked) return { name: "DKIM", status: "warn", summary: `The DKIM record ${revoked.selector}._domainkey has an empty key (it was switched off). Turn DKIM on again in your email provider.` };
  const checked = f.dkim.map((d) => d.selector).join(", ");
  if (provider) return { name: "DKIM", status: "bad", summary: `No DKIM key found for ${provider.name}: emails aren't signed, so they're more likely to land in spam. ${provider.dkimHelp}` };
  return { name: "DKIM", status: "warn", summary: `Couldn't find a DKIM key under the usual names (checked: ${checked || "none"}). Your email provider's settings show the exact record (its "selector"); after adding it, check again with that selector.` };
}

function dmarcCheck(f: DnsFacts, noEmail: boolean): Check {
  const records = f.dmarc.filter((t) => /^v=DMARC1(\s|;|$)/i.test(t.trim()));
  if (!records.length) {
    if (noEmail) return { name: "DMARC", status: "warn", summary: "No DMARC record. This domain doesn't seem to send email, so tell mail servers to reject anything claiming to come from it.", fix: { type: "TXT", name: "_dmarc", value: "v=DMARC1; p=reject" } };
    return {
      name: "DMARC",
      status: "bad",
      summary: "No DMARC record: Gmail and Yahoo expect one from businesses that send email, and without it anyone can pretend to be you more easily. Start with p=none (watch only); to get reports, add rua=mailto:<an address you read>.",
      fix: { type: "TXT", name: "_dmarc", value: "v=DMARC1; p=none" },
    };
  }
  if (records.length > 1) return { name: "DMARC", status: "bad", summary: `There are ${records.length} DMARC records. Only one is allowed, so mail servers ignore them. Keep one and delete the others.` };
  const tags = Object.fromEntries(records[0].split(";").map((p) => p.trim().split("=").map((s) => s.trim().toLowerCase())).filter((p) => p.length === 2));
  const policy = tags.p;
  if (!["none", "quarantine", "reject"].includes(policy)) return { name: "DMARC", status: "bad", summary: 'The DMARC record has no valid policy. It needs "p=none", "p=quarantine" or "p=reject".', fix: { type: "TXT", name: "_dmarc", value: `${records[0].trim().replace(/;?\s*$/, "")}; p=none`, replaces: true } };
  const pct = tags.pct && tags.pct !== "100" ? ` for ${tags.pct}% of email` : "";
  if (policy === "none") return { name: "DMARC", status: "warn", summary: "DMARC is set to watch only (p=none): fake emails still get through. Once SPF and DKIM pass for every tool you send with (a few weeks of reports), change it to p=quarantine." };
  return { name: "DMARC", status: "ok", summary: `DMARC is set up (p=${policy}${pct}).` };
}

export function checkEmailRecords(f: DnsFacts): EmailRecordsResult {
  const provider = f.mx ? detectProvider(f.mx) : null;
  const noEmail = Array.isArray(f.mx) && f.mx.length === 0;
  const mx: Check =
    f.mx === null
      ? { name: "Receiving email (MX)", status: "warn", summary: "The MX records couldn't be looked up just now. Try again in a minute." }
      : noEmail
        ? { name: "Receiving email (MX)", status: "warn", summary: `No MX records: ${f.domain} can't receive email. That's fine if nobody uses an email address at this domain.` }
        : { name: "Receiving email (MX)", status: "ok", summary: `Email is received by ${provider?.name ?? f.mx.map(host).join(", ")}.` };
  const checks = [mx, spfCheck(f, provider, noEmail), ...(noEmail ? [] : [dkimCheck(f, provider)]), dmarcCheck(f, noEmail)];
  return { provider: provider?.name ?? null, checks };
}

const LABEL = { ok: "OK", warn: "Needs a look", bad: "Problem" } as const;

/** For Baba (domain_email_check): each check, then the exact record to add or replace. */
export function emailRecordsText(r: EmailRecordsResult, domain: string) {
  const lines = [`Email records for ${domain}${r.provider ? ` (email by ${r.provider})` : ""}:`];
  for (const c of r.checks) {
    lines.push(`- ${c.name}: ${LABEL[c.status]}. ${c.summary}`);
    if (c.fix) {
      const many = /^There are \d+ /.test(c.summary);
      if (!c.fix.replaces) lines.push(`  Fix: add a TXT record, name "${c.fix.name}", value "${c.fix.value}"`);
      else if (many) lines.push(`  Fix: replace the ${c.name} records with ONE TXT record, name "${c.fix.name}", value "${c.fix.value}"`);
      else lines.push(`  Fix: change the ${c.name} TXT record (name "${c.fix.name}") to "${c.fix.value}"`);
    }
  }
  const fixes = r.checks.filter((c) => c.status !== "ok").length;
  lines.push(
    fixes
      ? `Change these where the domain's DNS is managed (often the company you bought the domain from, or Cloudflare/Hostinger). Name "@" means the domain itself. Changes can take a few hours to show; then check again. Other tools that send email as ${domain} (newsletters, shops, booking systems) each need their own SPF "include:" and DKIM record from their settings.`
      : "Everything needed for email to reach inboxes is in place.",
  );
  return lines.join("\n");
}
