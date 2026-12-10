/**
 * Hostinger API client used by Baba's Hostinger connection (an API token made in hPanel).
 * Endpoints and fields follow Hostinger's official SDK (hostinger-api-sdk) and its MCP server:
 * - GET    /api/domains/v1/portfolio            domains in the account
 * - GET    /api/domains/v1/portfolio/{domain}   details, including name_servers
 * - GET    /api/dns/v1/zones/{domain}           records: [{ name, type, ttl, records: [{ content, is_disabled }] }]
 * - PUT    /api/dns/v1/zones/{domain}           { overwrite, zone: [{ name, type, ttl, records: [{ content }] }] }
 *          overwrite true REPLACES every record with the same name and type; false adds
 * - POST   /api/dns/v1/zones/{domain}/validate  same body, changes nothing
 * - DELETE /api/dns/v1/zones/{domain}           { filters: [{ name, type }] }
 * - GET    /api/dns/v1/snapshots/{domain}       saved versions of the zone; POST …/{id}/restore rolls back
 * - GET    /api/dns/v1/propagation/{host}/{type} what the domain's real nameservers and resolvers serve
 * Hostinger's own DNS servers end in dns-parking.com: the zone here only counts when the domain uses them.
 * No "server-only" import: the unit tests drive this file with a fake Hostinger.
 */

import { dnsValuePointsAtBaba, OWN_SITE_REFUSAL } from "@/lib/app-host";
import { cleanDomain, vercelDnsRecords, VercelError, type VercelApi } from "./vercel-api";

export const HOSTINGER_API = "https://developers.hostinger.com";
export const HOSTINGER_NS = /\.dns-parking\.com\.?$/i;

export class HostingerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type ZoneRecord = { name: string; type: string; ttl?: number; records: { content: string; is_disabled?: boolean }[] };
export type ZoneEntry = { name: string; type: string; ttl?: number; records: { content: string }[] };
export type HostingerDomain = { domain: string; status: string; type: string; expiresAt: string | null };

type Options = { fetch?: typeof fetch; baseUrl?: string };

function friendly(status: number, message: string, errors?: Record<string, unknown>) {
  if (status === 401) return "Hostinger didn't accept the API token (wrong, expired or deleted). Make a new one in hPanel (Account → API) and connect again.";
  if (status === 403) return `Hostinger refused this (${message || "no permission"}). The token may not have access to this domain.`;
  if (status === 429) return "Hostinger's rate limit was reached. Wait a minute and try again.";
  const details = errors
    ? Object.entries(errors)
        .flatMap(([field, list]) => (Array.isArray(list) ? list.map((m) => `${field}: ${String(m)}`) : []))
        .slice(0, 5)
        .join("; ")
    : "";
  return [message || `Hostinger answered with error ${status}.`, details].filter(Boolean).join(" ");
}

export function createHostingerApi(token: string, options: Options = {}) {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? HOSTINGER_API).replace(/\/+$/, "");

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(base + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new HostingerError(`Couldn't reach Hostinger: ${error instanceof Error ? error.message : "no answer"}.`, 0);
    }
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      const err = (data && typeof data === "object" ? data : {}) as { message?: string; errors?: Record<string, unknown> };
      throw new HostingerError(friendly(response.status, err.message ?? "", err.errors), response.status);
    }
    return data as T;
  }

  /** Lists come back as an array, or wrapped in { data: [...] } on paged endpoints. */
  const list = <T>(data: unknown): T[] => (Array.isArray(data) ? data : Array.isArray((data as { data?: unknown })?.data) ? (data as { data: T[] }).data : []) as T[];
  const enc = encodeURIComponent;

  const api = {
    async domains(): Promise<HostingerDomain[]> {
      const data = await call<unknown>("GET", "/api/domains/v1/portfolio");
      return list<{ domain?: string | null; status?: string; type?: string; expires_at?: string | null }>(data)
        .filter((d) => d.domain)
        .map((d) => ({ domain: String(d.domain).toLowerCase(), status: d.status ?? "", type: d.type ?? "", expiresAt: d.expires_at ?? null }));
    },

    /** The domain's details if it's registered in this account, else null. */
    async domain(name: string) {
      try {
        const d = await call<{ domain?: string; status?: string; name_servers?: { ns1?: string; ns2?: string } | null }>("GET", `/api/domains/v1/portfolio/${enc(name)}`);
        return { domain: d.domain ?? name, status: d.status ?? "", nameServers: [d.name_servers?.ns1, d.name_servers?.ns2].filter((n): n is string => Boolean(n)) };
      } catch (error) {
        if (error instanceof HostingerError && (error.status === 404 || error.status === 422)) return null;
        throw error;
      }
    },

    async zone(domain: string): Promise<ZoneRecord[]> {
      return list<ZoneRecord>(await call<unknown>("GET", `/api/dns/v1/zones/${enc(domain)}`));
    },

    validate(domain: string, zone: ZoneEntry[], overwrite: boolean) {
      return call("POST", `/api/dns/v1/zones/${enc(domain)}/validate`, { overwrite, zone });
    },

    update(domain: string, zone: ZoneEntry[], overwrite: boolean) {
      return call("PUT", `/api/dns/v1/zones/${enc(domain)}`, { overwrite, zone });
    },

    remove(domain: string, filters: { name: string; type: string }[]) {
      return call("DELETE", `/api/dns/v1/zones/${enc(domain)}`, { filters });
    },

    async snapshots(domain: string) {
      const data = await call<unknown>("GET", `/api/dns/v1/snapshots/${enc(domain)}`);
      return list<{ id: number; reason?: string; created_at?: string }>(data)
        .map((s) => ({ id: s.id, reason: s.reason ?? "", createdAt: s.created_at ?? "" }))
        .sort((a, b) => (b.createdAt === a.createdAt ? b.id - a.id : b.createdAt.localeCompare(a.createdAt)));
    },

    restore(domain: string, snapshotId: number) {
      return call("POST", `/api/dns/v1/snapshots/${enc(domain)}/${snapshotId}/restore`);
    },

    /** What the domain's own nameservers serve now, and what resolvers around the world see. */
    async propagation(host: string, type: string) {
      const data = await call<{
        authoritative?: { zone?: string; nameservers?: { nameserver?: string; records?: string[] | null }[] };
        vantage_points?: { location?: string; country?: string; records?: string[] | null; is_propagated?: boolean }[];
      }>("GET", `/api/dns/v1/propagation/${enc(host)}/${enc(type)}`);
      const nameservers = (data.authoritative?.nameservers ?? []).map((n) => ({ nameserver: (n.nameserver ?? "").toLowerCase(), records: n.records ?? [] }));
      const points = data.vantage_points ?? [];
      return {
        nameservers,
        served: [...new Set(nameservers.flatMap((n) => n.records))],
        propagated: points.filter((p) => p.is_propagated).length,
        locations: points.length,
      };
    },
  };
  return api;
}

export type HostingerApi = ReturnType<typeof createHostingerApi>;

/**
 * Who answers for the domain's DNS: Hostinger (dns-parking.com nameservers) or someone else.
 * Asks the real nameservers first; falls back to the registration's nameservers.
 */
export async function dnsProvider(api: HostingerApi, apex: string): Promise<{ atHostinger: boolean; nameservers: string[]; registeredHere: boolean }> {
  const registered = await api.domain(apex).catch(() => null);
  const live = await api.propagation(apex, "NS").catch(() => null);
  const fromLive = live ? [...new Set([...live.served.map((r) => r.toLowerCase().replace(/\.$/, "")), ...live.nameservers.map((n) => n.nameserver.replace(/\.$/, ""))])].filter(Boolean) : [];
  const nameservers = fromLive.length ? fromLive : (registered?.nameServers ?? []).map((n) => n.toLowerCase());
  return { atHostinger: nameservers.length > 0 && nameservers.every((n) => HOSTINGER_NS.test(n)), nameservers, registeredHere: Boolean(registered) };
}

// ---- Planning DNS changes ----

export type WantedRecord = { type: "A" | "CNAME" | "TXT"; name: string; value: string; why: "site" | "verify" };
export type DnsPlan = {
  /** Replaced as a whole (overwrite): the site's A or CNAME. */
  replace: ZoneEntry[];
  /** Added next to what's there: verification TXT, the CAA that lets Vercel's certificate through. */
  add: ZoneEntry[];
  /** Removed because they'd send visitors elsewhere (AAAA/ALIAS at the same name, A next to a CNAME). */
  remove: { name: string; type: string }[];
  /** Readable list of every change, old → new. */
  changes: string[];
  /** Records that stay exactly as they are (email, other services). */
  kept: string[];
};

const norm = (value: string) => value.trim().replace(/^"|"$/g, "").replace(/\.$/, "").toLowerCase();
const live = (r: ZoneRecord) => r.records.filter((x) => !x.is_disabled).map((x) => x.content);
const TTL = 300;

/** The changes that point a domain's records at Vercel, without touching email or anything else. */
export function planDnsForVercel(zone: ZoneRecord[], wantedIn: WantedRecord[]): DnsPlan {
  // The bare domain and www often ask for the same proof record: once is enough
  const wanted = [...new Map(wantedIn.map((w) => [`${w.name} ${w.type} ${norm(w.value)}`, w])).values()];
  const plan: DnsPlan = { replace: [], add: [], remove: [], changes: [], kept: [] };
  const find = (name: string, type: string) => zone.filter((r) => r.name === name && r.type.toUpperCase() === type);
  const values = (name: string, type: string) => find(name, type).flatMap(live);
  const site = wanted.filter((w) => w.why === "site");
  const names = new Set<string>();

  for (const name of new Set(site.map((w) => w.name))) {
    names.add(name);
    const mine = site.filter((w) => w.name === name);
    const type = mine[0].type;
    const target = [...new Set(mine.map((w) => w.value))];
    const now = values(name, type);
    const same = now.length === target.length && now.every((v) => target.some((t) => norm(t) === norm(v)));
    if (!same) {
      plan.replace.push({ name, type, ttl: TTL, records: target.map((content) => ({ content })) });
      plan.changes.push(`${type} ${name}: ${now.length ? now.join(", ") : "(none)"} → ${target.join(", ")}`);
    }
    // Anything else at this name that would send visitors somewhere else
    const conflicts = type === "A" ? ["AAAA", "ALIAS", "CNAME"] : ["A", "AAAA", "ALIAS"];
    for (const other of conflicts) {
      const old = values(name, other);
      if (find(name, other).length) {
        plan.remove.push({ name, type: other });
        plan.changes.push(`${other} ${name}: ${old.join(", ") || "(disabled)"} → removed (it would send visitors elsewhere)`);
      }
    }
  }

  for (const w of wanted.filter((x) => x.why === "verify")) {
    if (values(w.name, w.type).some((v) => norm(v) === norm(w.value))) continue;
    plan.add.push({ name: w.name, type: w.type, ttl: TTL, records: [{ content: w.value }] });
    plan.changes.push(`${w.type} ${w.name}: + ${w.value} (proves to Vercel the domain is yours)`);
  }

  // A CAA record that only allows other certificate issuers would block Vercel's https certificate
  for (const name of new Set(["@", ...names])) {
    const caa = values(name, "CAA");
    if (caa.length && !caa.some((v) => /letsencrypt\.org/i.test(v))) {
      plan.add.push({ name, type: "CAA", ttl: TTL, records: [{ content: '0 issue "letsencrypt.org"' }] });
      plan.changes.push(`CAA ${name}: + 0 issue "letsencrypt.org" (so Vercel can issue the https certificate; existing CAA records stay)`);
    }
  }

  const touched = new Set([...plan.replace, ...plan.add].map((e) => `${e.name} ${e.type}`).concat(plan.remove.map((e) => `${e.name} ${e.type}`)));
  for (const r of zone) {
    if (touched.has(`${r.name} ${r.type.toUpperCase()}`) || ["SOA", "NS"].includes(r.type.toUpperCase())) continue;
    plan.kept.push(`${r.type} ${r.name}`);
  }
  plan.kept = [...new Set(plan.kept)];
  return plan;
}

export const planIsEmpty = (plan: DnsPlan) => !plan.replace.length && !plan.add.length && !plan.remove.length;

/**
 * Applies a plan safely: checks it with Hostinger first, notes the newest snapshot (the zone as it
 * is now) and, if a step fails half-way, restores that snapshot so nothing is left half-changed.
 */
export async function applyDnsPlan(api: HostingerApi, domain: string, plan: DnsPlan) {
  const before = (await api.snapshots(domain).catch(() => []))[0]?.id ?? null;
  if (plan.replace.length) await api.validate(domain, plan.replace, true);
  if (plan.add.length) await api.validate(domain, plan.add, false);
  try {
    if (plan.remove.length) await api.remove(domain, plan.remove);
    if (plan.replace.length) await api.update(domain, plan.replace, true);
    if (plan.add.length) await api.update(domain, plan.add, false);
  } catch (error) {
    let restored = false;
    if (before !== null) restored = await api.restore(domain, before).then(() => true, () => false);
    const reason = error instanceof Error ? error.message : "unknown error";
    throw new HostingerError(`Hostinger didn't accept the DNS change (${reason}). ${restored ? "The DNS was put back exactly as it was." : before === null ? "" : "Putting it back failed too: check the DNS records in hPanel."}`.trim(), error instanceof HostingerError ? error.status : 0);
  }
  return { snapshotBefore: before };
}

/** For edits Baba asks for directly (e.g. an email provider's records). */
export const EDITABLE_TYPES = new Set(["A", "AAAA", "CNAME", "ALIAS", "MX", "TXT", "SRV", "CAA"]);

const text = (input: Record<string, unknown>, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

/** One record change Baba asks for in hostinger_dns_update. */
type Change = { action: "set" | "add" | "remove"; name: string; type: string; values: string[]; ttl?: number };

export function readChanges(input: Record<string, unknown>): Change[] | string {
  const raw = Array.isArray(input.changes) ? input.changes : [];
  if (!raw.length) return "List the changes: [{ action: set | add | remove, name, type, values }].";
  if (raw.length > 30) return "At most 30 changes at once.";
  const out: Change[] = [];
  for (const item of raw) {
    const c = (item ?? {}) as Record<string, unknown>;
    const action = text(c, "action");
    const type = text(c, "type").toUpperCase();
    const name = text(c, "name") || "@";
    const values = Array.isArray(c.values) ? c.values.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()) : [];
    if (!["set", "add", "remove"].includes(action)) return `Unknown action "${action}" (set, add or remove).`;
    if (!EDITABLE_TYPES.has(type)) return `Baba can't change ${type || "that kind of"} records (allowed: ${[...EDITABLE_TYPES].join(", ")}). Nameserver changes are made in hPanel.`;
    if (!/^(@|\*|[a-z0-9_*]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*)$/i.test(name) || name.length > 200) return `"${name}" isn't a valid record name (use @ for the domain itself, or e.g. www, mail, _dmarc).`;
    if (action !== "remove" && (!values.length || values.some((v) => v.length > 2000))) return `Give the value(s) for ${type} ${name}.`;
    if (action !== "remove" && values.some((v) => dnsValuePointsAtBaba(type, v))) return OWN_SITE_REFUSAL;
    const ttl = typeof c.ttl === "number" && c.ttl >= 60 && c.ttl <= 86400 ? Math.round(c.ttl) : undefined;
    out.push({ action: action as Change["action"], name: name.toLowerCase(), type, values, ttl });
  }
  return out;
}

export function changesPlan(changes: Change[]): DnsPlan {
  const entry = (c: Change): ZoneEntry => ({ name: c.name, type: c.type, ttl: c.ttl ?? 3600, records: c.values.map((content) => ({ content })) });
  return {
    replace: changes.filter((c) => c.action === "set").map(entry),
    add: changes.filter((c) => c.action === "add").map(entry),
    remove: changes.filter((c) => c.action === "remove").map((c) => ({ name: c.name, type: c.type })),
    changes: changes.map((c) => (c.action === "remove" ? `${c.type} ${c.name}: removed` : `${c.type} ${c.name}: ${c.action === "set" ? "set to" : "+"} ${c.values.join(", ")}`)),
    kept: [],
  };
}

export function zoneText(zone: ZoneRecord[]) {
  const rows = zone
    .filter((r) => !["SOA"].includes(r.type.toUpperCase()))
    .sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type))
    .map((r) => `- ${r.type} ${r.name}${r.ttl ? ` (TTL ${r.ttl})` : ""}: ${r.records.map((x) => `${x.content}${x.is_disabled ? " [disabled]" : ""}`).join(" | ")}`);
  return rows.length ? rows.join("\n") : "(no records)";
}

// ---- Pointing a domain at a Vercel project (Vercel's side and Hostinger's side together) ----

type VercelSide = Pick<VercelApi, "project" | "addDomain" | "projectDomain" | "verifyDomain" | "domainConfig">;

/**
 * Adds the domain (and www, or the bare domain, redirecting to it) to the Vercel project, then
 * points its DNS at Vercel in Hostinger: only the website records change; email and other records stay.
 */
export async function pointDomainAtVercel(
  vercel: VercelSide,
  hostinger: HostingerApi,
  input: { project: string; domain: string; includeOther?: boolean },
): Promise<{ text: string; isError: boolean; snapshotBefore?: number | null; changed?: boolean }> {
  const project = input.project;
  const main = cleanDomain(input.domain);
  if (!(await vercel.project(project))) return { text: `There's no Vercel project called "${project}". Deploy it first with vercel_deploy.`, isError: true };

  const add = async (domain: string, redirectTo?: string) => {
    try {
      return await vercel.addDomain(project, domain, redirectTo);
    } catch (error) {
      if (error instanceof VercelError && (error.status === 409 || /already/i.test(error.message))) {
        return vercel.projectDomain(project, domain).catch(() => {
          throw new Error(`${domain} is already used by another Vercel project or account. Remove it there first, then try again.`);
        });
      }
      throw error;
    }
  };

  const first = await add(main);
  const apex = first.apexName || main;
  const other = input.includeOther === false ? null : main === apex ? `www.${apex}` : main === `www.${apex}` ? apex : null;
  const added = [{ domain: main, info: first }];
  if (other) added.push({ domain: other, info: await add(other, main) });

  const wanted: WantedRecord[] = [];
  for (const a of added) wanted.push(...(await vercelDnsRecords(vercel as VercelApi, a.domain, a.info)).records);
  const manual = wanted.map((r) => `- Type ${r.type}, name ${r.name}, value ${r.value}`).join("\n");
  const names = added.map((a) => a.domain).join(" and ");

  const provider = await dnsProvider(hostinger, apex);
  if (!provider.atHostinger) {
    return {
      text: [
        `${names} ${added.length > 1 ? "are" : "is"} added to the Vercel project "${project}", but ${apex}'s DNS isn't run by Hostinger${provider.nameservers.length ? ` (its nameservers are ${provider.nameservers.join(", ")})` : ""}, so changing it in Hostinger wouldn't do anything.`,
        `Add these records where the DNS is managed (the company those nameservers belong to):\n${manual}`,
        provider.registeredHere
          ? "The domain is registered at Hostinger: if the user would rather Hostinger ran its DNS, they can switch to Hostinger's nameservers in hPanel (Domains → the domain → DNS / Nameservers). Copy any email records across first, or email stops. Then ask again."
          : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      isError: false,
      changed: false,
    };
  }

  const zone = await hostinger.zone(apex);
  const plan = planDnsForVercel(zone, wanted);
  if (planIsEmpty(plan)) {
    const verified = await Promise.all(added.map((a) => vercel.verifyDomain(project, a.domain).then((v) => v.verified, () => false)));
    return {
      text: `Hostinger's DNS for ${names} already points at Vercel; nothing needed changing.${verified.every(Boolean) ? " Vercel confirms the domain." : " Vercel hasn't confirmed it yet: DNS can take up to an hour to spread. Check later with vercel_check_domain."}`,
      isError: false,
      changed: false,
    };
  }
  const { snapshotBefore } = await applyDnsPlan(hostinger, apex, plan);
  await Promise.all(added.map((a) => vercel.verifyDomain(project, a.domain).catch(() => null)));
  return {
    text: [
      `Done: ${names} now point${added.length > 1 ? "" : "s"} at the Vercel project "${project}" in Hostinger's DNS${other ? ` (${other} sends visitors on to ${main})` : ""}.`,
      `Changed:\n${plan.changes.map((c) => `- ${c}`).join("\n")}`,
      plan.kept.length ? `Left exactly as they were (email and other services): ${plan.kept.join(", ")}.` : "",
      snapshotBefore !== null ? `To undo, restore Hostinger DNS snapshot ${snapshotBefore} (hostinger_restore_dns).` : "",
      "The change reaches most visitors within minutes to an hour (sometimes up to 48 hours). Vercel then sets up https by itself. Check with vercel_check_domain or hostinger_check_dns.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    isError: false,
    snapshotBefore,
    changed: true,
  };
}
