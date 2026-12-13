import "server-only";
import { Resolver } from "node:dns/promises";
import type { AppContext } from "@/lib/data/context";
import { rateLimitedShared } from "@/lib/rate-limit";
import { checkEmailRecords, COMMON_SELECTORS, detectProvider, emailRecordsText, spfLookupCount, type DnsFacts, type EmailRecordsResult } from "./email-records";

/** The DNS questions the check asks (swapped out in tests: this server may have no DNS). */
export type Dns = { mx: (name: string) => Promise<string[]>; txt: (name: string) => Promise<string[]> };

export class DomainCheckError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const EMPTY = new Set(["ENODATA", "ENOTFOUND", "ENOTIMP"]);
const code = (error: unknown) => (error as { code?: string })?.code ?? "";

function systemDns(): Dns {
  const resolver = new Resolver({ timeout: 4000, tries: 2 });
  const quiet = async <T>(work: Promise<T[]>) => {
    try {
      return await work;
    } catch (error) {
      if (EMPTY.has(code(error))) return [];
      throw error;
    }
  };
  return {
    mx: async (name) => (await quiet(resolver.resolveMx(name))).sort((a, b) => a.priority - b.priority).map((m) => m.exchange),
    // A TXT record can come in several pieces: join them
    txt: async (name) => (await quiet(resolver.resolveTxt(name))).map((chunks) => chunks.join("")),
  };
}

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SELECTOR = /^[a-z0-9]([a-z0-9_-]{0,62})$/i;

/** "https://www.Example.com/about" → "example.com" style input cleaning (keeps sub-domains people send email from). */
export function cleanEmailDomain(input: string) {
  const d = input.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^[^@/]*@/, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  return d.startsWith("www.") ? d.slice(4) : d;
}

/** Looks up everything the check needs: MX, SPF (with its lookups), the provider's DKIM keys and DMARC. */
export async function lookupEmailRecords(domain: string, selectors: string[] = [], dns: Dns = systemDns()): Promise<DnsFacts> {
  let mx: string[] | null;
  try {
    mx = await dns.mx(domain);
  } catch {
    mx = null;
  }
  const [txt, dmarc] = await Promise.all([dns.txt(domain), dns.txt(`_dmarc.${domain}`)]);
  const provider = mx ? detectProvider(mx) : null;
  const names = [...new Set([...(provider?.dkimSelectors ?? []), ...selectors, ...(provider || selectors.length ? [] : COMMON_SELECTORS)])].slice(0, 10);
  const dkim = mx?.length === 0 ? [] : await Promise.all(names.map(async (selector) => ({ selector, txt: await dns.txt(`${selector}._domainkey.${domain}`).catch(() => []) })));
  const spfLookups = txt.some((t) => /^v=spf1(\s|$)/i.test(t.trim())) ? await spfLookupCount(domain, (n) => dns.txt(n).catch(() => [])).catch(() => null) : null;
  return { domain, mx, txt, dmarc, dkim, spfLookups };
}

/** Checks a domain for the website page and Baba. Anyone in a workspace may check (it only reads public DNS). */
export async function checkDomainEmail(ctx: AppContext, input: { domain: unknown; selectors?: unknown }, dns?: Dns): Promise<{ domain: string; result: EmailRecordsResult; text: string }> {
  const domain = cleanEmailDomain(typeof input.domain === "string" ? input.domain : "");
  if (!DOMAIN.test(domain)) throw new DomainCheckError("Give a domain name like annsbakery.co.uk.");
  const selectors = (Array.isArray(input.selectors) ? input.selectors : typeof input.selectors === "string" ? input.selectors.split(/[\s,]+/) : [])
    .map((s) => String(s).trim().replace(/\._domainkey.*$/i, ""))
    .filter((s) => SELECTOR.test(s))
    .slice(0, 5);
  if (await rateLimitedShared(`email-check:${ctx.workspace.id}`, 30, 10 * 60_000)) throw new DomainCheckError("That's a lot of checks in a few minutes. Try again in a little while.", 429);
  let facts: DnsFacts;
  try {
    facts = await lookupEmailRecords(domain, selectors, dns);
  } catch {
    throw new DomainCheckError("The DNS lookup didn't answer just now. Try again in a minute.", 502);
  }
  if (facts.mx?.length === 0 && !facts.txt.length && !facts.dmarc.length) {
    throw new DomainCheckError(`${domain} has no DNS records. Check the spelling, or that the domain is registered.`, 404);
  }
  const result = checkEmailRecords(facts);
  return { domain, result, text: emailRecordsText(result, domain) };
}

/** The domain_email_check tool. */
export async function domainEmailCheckForBaba(ctx: AppContext, input: Record<string, unknown>) {
  try {
    return { text: (await checkDomainEmail(ctx, { domain: input.domain, selectors: input.dkim_selectors })).text, isError: false };
  } catch (error) {
    return { text: error instanceof Error ? error.message : "The check didn't work.", isError: true };
  }
}
