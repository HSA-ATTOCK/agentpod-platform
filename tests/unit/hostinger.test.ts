import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDnsPlan, changesPlan, createHostingerApi, dnsProvider, HostingerError, planDnsForVercel, pointDomainAtVercel, readChanges, type ZoneRecord } from "../../src/lib/integrations/hostinger-api";
import { VercelError } from "../../src/lib/integrations/vercel-api";

/** A typical Hostinger zone for a domain whose website and email are at Hostinger. */
const HOSTINGER_DEFAULT = (): ZoneRecord[] => [
  { name: "@", type: "A", ttl: 14400, records: [{ content: "2.57.91.91" }] },
  { name: "@", type: "AAAA", ttl: 14400, records: [{ content: "2a02:4780:1:1::1" }] },
  { name: "www", type: "CNAME", ttl: 14400, records: [{ content: "acme.co.uk." }] },
  { name: "@", type: "MX", ttl: 14400, records: [{ content: "5 mx1.hostinger.com" }, { content: "10 mx2.hostinger.com" }] },
  { name: "@", type: "TXT", ttl: 14400, records: [{ content: '"v=spf1 include:_spf.mail.hostinger.com ~all"' }] },
  { name: "@", type: "CAA", ttl: 14400, records: [{ content: '0 issue "sectigo.com"' }] },
  { name: "@", type: "NS", ttl: 86400, records: [{ content: "ns1.dns-parking.com" }, { content: "ns2.dns-parking.com" }] },
];

/**
 * A fake Hostinger following the official SDK: overwrite replaces records with the same name and
 * type, otherwise adds; every change saves a snapshot of the zone; restore puts a snapshot back.
 */
function fakeHostinger(options: { nameservers?: string[]; failUpdate?: boolean; propagationDown?: boolean; zone?: ZoneRecord[] } = {}) {
  let zone: ZoneRecord[] = options.zone ?? HOSTINGER_DEFAULT();
  const snapshots: { id: number; created_at: string; zone: ZoneRecord[] }[] = [{ id: 7, created_at: "2026-12-01T10:00:00Z", zone: structuredClone(zone) }];
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const nameservers = options.nameservers ?? ["ns1.dns-parking.com", "ns2.dns-parking.com"];
  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
  const save = () => snapshots.push({ id: snapshots[snapshots.length - 1].id + 1, created_at: `2026-12-0${snapshots.length + 1}T10:00:00Z`, zone: structuredClone(zone) });
  const valid = (entries: { name: string; type: string; records: { content: string }[] }[]) =>
    entries.every((e) => e.name && e.type && e.records.length && e.records.every((r) => r.content.trim())) && !entries.some((e) => e.type === "CNAME" && e.name === "@");

  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body });
    if (new Headers(init.headers).get("authorization") !== "Bearer good") return json(401, { message: "Unauthenticated." });
    const p = decodeURIComponent(url.pathname);

    if (method === "GET" && p === "/api/domains/v1/portfolio") return json(200, [{ id: 1, domain: "acme.co.uk", type: "domain", status: "active", expires_at: "2027-05-01T00:00:00Z" }, { id: 2, domain: null, type: "free_domain", status: "pending_setup" }]);
    if (method === "GET" && p === "/api/domains/v1/portfolio/acme.co.uk") return json(200, { domain: "acme.co.uk", status: "active", name_servers: { ns1: nameservers[0], ns2: nameservers[1] } });
    if (method === "GET" && p.startsWith("/api/domains/v1/portfolio/")) return json(404, { message: "Domain not found." });
    if (method === "GET" && p.startsWith("/api/dns/v1/propagation/")) {
      if (options.propagationDown) return json(404, { message: "DNS checker busy", error: 2025 });
      return json(200, { authoritative: { zone: "acme.co.uk", nameservers: nameservers.map((n) => ({ nameserver: n, records: nameservers, ttl: 86400 })) }, vantage_points: [{ location: "London", records: [], is_propagated: true }] });
    }
    if (p === "/api/dns/v1/zones/acme.co.uk/validate" && method === "POST") return valid(body.zone) ? json(200, { message: "Request accepted" }) : json(422, { message: "The given data was invalid.", errors: { "zone.0.records": ["Invalid record"] } });
    if (p === "/api/dns/v1/zones/acme.co.uk") {
      if (method === "GET") return json(200, zone);
      if (method === "DELETE") {
        zone = zone.filter((r) => !body.filters.some((f: { name: string; type: string }) => f.name === r.name && f.type === r.type));
        save();
        return json(200, { message: "Request accepted" });
      }
      if (method === "PUT") {
        if (options.failUpdate) return json(500, { message: "Internal error" });
        if (!valid(body.zone)) return json(422, { message: "The given data was invalid." });
        for (const e of body.zone as ZoneRecord[]) {
          const existing = zone.find((r) => r.name === e.name && r.type === e.type);
          if (body.overwrite || !existing) {
            zone = zone.filter((r) => !(r.name === e.name && r.type === e.type));
            zone.push({ name: e.name, type: e.type, ttl: e.ttl, records: e.records.map((r) => ({ content: r.content })) });
          } else {
            existing.records.push(...e.records.map((r) => ({ content: r.content })));
          }
        }
        save();
        return json(200, { message: "Request accepted" });
      }
    }
    if (method === "GET" && p === "/api/dns/v1/snapshots/acme.co.uk") return json(200, snapshots.map(({ id, created_at }) => ({ id, reason: "update", created_at })));
    const restore = p.match(/^\/api\/dns\/v1\/snapshots\/acme\.co\.uk\/(\d+)\/restore$/);
    if (method === "POST" && restore) {
      const snap = snapshots.find((s) => s.id === Number(restore[1]));
      if (!snap) return json(404, { message: "Snapshot not found." });
      zone = structuredClone(snap.zone);
      return json(200, { message: "Request accepted" });
    }
    return json(404, { message: `No fake for ${method} ${p}` });
  };
  return { fetch: fetchImpl as typeof fetch, calls, zone: () => zone, snapshots };
}

/** Vercel's side, as vercel-api returns it. */
function fakeVercelSide(options: { verified?: boolean; taken?: string[] } = {}) {
  const added: { domain: string; redirect?: string }[] = [];
  const verified: string[] = [];
  return {
    added,
    verified,
    api: {
      project: async (name: string) => (name === "acme-site" ? { id: "prj_1", name } : null),
      addDomain: async (_project: string, domain: string, redirectTo?: string) => {
        if (options.taken?.includes(domain)) throw new VercelError("Domain already in use", 409, "domain_already_in_use");
        added.push({ domain, redirect: redirectTo });
        return { name: domain, apexName: "acme.co.uk", verified: options.verified ?? false, verification: options.verified ? [] : [{ type: "TXT", domain: "_vercel.acme.co.uk", value: "vc-domain-verify=acme.co.uk,abc", reason: "pending" }] };
      },
      projectDomain: async (_project: string, domain: string) => {
        if (options.taken?.includes(domain)) throw new VercelError("Not found", 404, "not_found");
        return { name: domain, apexName: "acme.co.uk", verified: true };
      },
      verifyDomain: async (_project: string, domain: string) => {
        verified.push(domain);
        return { verified: true };
      },
      domainConfig: async (domain: string) => ({
        misconfigured: true,
        recommendedIPv4: domain === "acme.co.uk" ? [{ rank: 1, value: ["216.198.79.1"] }] : [],
        recommendedCNAME: [{ rank: 1, value: "d1e2f3.vercel-dns-017.com." }],
      }),
    },
  };
}

const find = (zone: ZoneRecord[], name: string, type: string) => zone.filter((r) => r.name === name && r.type === type).flatMap((r) => r.records.map((x) => x.content));

test("hostinger: the plan changes only the website records and keeps email", () => {
  const plan = planDnsForVercel(HOSTINGER_DEFAULT(), [
    { type: "A", name: "@", value: "216.198.79.1", why: "site" },
    { type: "CNAME", name: "www", value: "d1e2f3.vercel-dns-017.com", why: "site" },
    { type: "TXT", name: "_vercel", value: "vc-domain-verify=abc", why: "verify" },
  ]);
  assert.deepEqual(plan.replace, [
    { name: "@", type: "A", ttl: 300, records: [{ content: "216.198.79.1" }] },
    { name: "www", type: "CNAME", ttl: 300, records: [{ content: "d1e2f3.vercel-dns-017.com" }] },
  ]);
  assert.deepEqual(plan.remove, [{ name: "@", type: "AAAA" }], "the IPv6 address would still send some visitors to the old host");
  assert.deepEqual(
    plan.add.map((e) => `${e.type} ${e.name} ${e.records[0].content}`),
    ["TXT _vercel vc-domain-verify=abc", 'CAA @ 0 issue "letsencrypt.org"'],
  );
  assert.ok(plan.kept.includes("MX @") && plan.kept.includes("TXT @"));
  assert.ok(!plan.kept.includes("NS @"));
  assert.match(plan.changes.join("\n"), /A @: 2\.57\.91\.91 → 216\.198\.79\.1/);
});

test("hostinger: pointing a domain at Vercel does both sides, keeps email, and gives an undo snapshot", async () => {
  const fake = fakeHostinger();
  const vercel = fakeVercelSide();
  const api = createHostingerApi("good", { fetch: fake.fetch });
  const result = await pointDomainAtVercel(vercel.api, api, { project: "acme-site", domain: "https://acme.co.uk/" });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.changed, true);
  assert.equal(result.snapshotBefore, 7);
  assert.deepEqual(vercel.added, [{ domain: "acme.co.uk", redirect: undefined }, { domain: "www.acme.co.uk", redirect: "acme.co.uk" }]);
  assert.deepEqual(vercel.verified.sort(), ["acme.co.uk", "www.acme.co.uk"]);

  const zone = fake.zone();
  assert.deepEqual(find(zone, "@", "A"), ["216.198.79.1"]);
  assert.deepEqual(find(zone, "@", "AAAA"), []);
  assert.deepEqual(find(zone, "www", "CNAME"), ["d1e2f3.vercel-dns-017.com"]);
  assert.deepEqual(find(zone, "_vercel", "TXT"), ["vc-domain-verify=acme.co.uk,abc"]);
  assert.deepEqual(find(zone, "@", "MX"), ["5 mx1.hostinger.com", "10 mx2.hostinger.com"], "email untouched");
  assert.deepEqual(find(zone, "@", "TXT"), ['"v=spf1 include:_spf.mail.hostinger.com ~all"'], "SPF untouched");
  assert.deepEqual(find(zone, "@", "CAA"), ['0 issue "sectigo.com"', '0 issue "letsencrypt.org"']);
  assert.match(result.text, /www\.acme\.co\.uk sends visitors on to acme\.co\.uk/);
  assert.match(result.text, /restore Hostinger DNS snapshot 7/);
  assert.match(result.text, /Left exactly as they were.*MX @/);
  // Checked with Hostinger before anything changed
  const firstWrite = fake.calls.findIndex((c) => c.method === "PUT" || c.method === "DELETE");
  const validations = fake.calls.filter((c, i) => c.path.endsWith("/validate") && i < firstWrite);
  assert.equal(validations.length, 2);

  // Undo puts everything back
  await api.restore("acme.co.uk", 7);
  assert.deepEqual(fake.zone(), HOSTINGER_DEFAULT());
});

test("hostinger: running it again changes nothing", async () => {
  const fake = fakeHostinger();
  const api = createHostingerApi("good", { fetch: fake.fetch });
  await pointDomainAtVercel(fakeVercelSide().api, api, { project: "acme-site", domain: "acme.co.uk" });
  const writes = fake.calls.filter((c) => c.method === "PUT" || c.method === "DELETE").length;
  const again = await pointDomainAtVercel(fakeVercelSide({ verified: true }).api, api, { project: "acme-site", domain: "acme.co.uk" });
  assert.equal(again.changed, false);
  assert.match(again.text, /already points at Vercel/);
  assert.equal(fake.calls.filter((c) => c.method === "PUT" || c.method === "DELETE").length, writes);
});

test("hostinger: www as the main address sends the bare domain to it", async () => {
  const fake = fakeHostinger();
  const vercel = fakeVercelSide();
  await pointDomainAtVercel(vercel.api, createHostingerApi("good", { fetch: fake.fetch }), { project: "acme-site", domain: "www.acme.co.uk" });
  assert.deepEqual(vercel.added, [{ domain: "www.acme.co.uk", redirect: undefined }, { domain: "acme.co.uk", redirect: "www.acme.co.uk" }]);
});

test("hostinger: when the domain's DNS is elsewhere, nothing is changed and the records are listed", async () => {
  const fake = fakeHostinger({ nameservers: ["ana.ns.cloudflare.com", "bob.ns.cloudflare.com"] });
  const result = await pointDomainAtVercel(fakeVercelSide().api, createHostingerApi("good", { fetch: fake.fetch }), { project: "acme-site", domain: "acme.co.uk" });
  assert.equal(result.changed, false);
  assert.equal(fake.calls.filter((c) => c.method === "PUT" || c.method === "DELETE").length, 0);
  assert.match(result.text, /isn't run by Hostinger \(its nameservers are ana\.ns\.cloudflare\.com, bob\.ns\.cloudflare\.com\)/);
  assert.match(result.text, /Type A, name @, value 216\.198\.79\.1/);
  assert.match(result.text, /Type CNAME, name www, value d1e2f3\.vercel-dns-017\.com/);
  assert.match(result.text, /registered at Hostinger/);
});

test("hostinger: if a change fails half-way, the DNS is put back as it was", async () => {
  const fake = fakeHostinger({ failUpdate: true });
  const api = createHostingerApi("good", { fetch: fake.fetch });
  await assert.rejects(pointDomainAtVercel(fakeVercelSide().api, api, { project: "acme-site", domain: "acme.co.uk" }), (e: unknown) => {
    assert.ok(e instanceof HostingerError);
    assert.match(e.message, /put back exactly as it was/);
    return true;
  });
  assert.ok(fake.calls.some((c) => c.method === "DELETE"), "the AAAA removal ran before the failure");
  assert.deepEqual(fake.zone(), HOSTINGER_DEFAULT());
});

test("hostinger: the project must exist, and a domain used elsewhere on Vercel is explained", async () => {
  const api = createHostingerApi("good", { fetch: fakeHostinger().fetch });
  const missing = await pointDomainAtVercel(fakeVercelSide().api, api, { project: "nope", domain: "acme.co.uk" });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /no Vercel project called "nope"/);
  await assert.rejects(pointDomainAtVercel(fakeVercelSide({ taken: ["acme.co.uk"] }).api, api, { project: "acme-site", domain: "acme.co.uk" }), /already used by another Vercel project/);
});

test("hostinger: tokens and validation errors get plain messages", async () => {
  const fake = fakeHostinger();
  await assert.rejects(createHostingerApi("bad", { fetch: fake.fetch }).domains(), /didn't accept the API token/);
  const api = createHostingerApi("good", { fetch: fake.fetch });
  await assert.rejects(api.validate("acme.co.uk", [{ name: "@", type: "CNAME", records: [{ content: "x.example.com" }] }], true), /The given data was invalid\. zone\.0\.records: Invalid record/);
  assert.deepEqual(await api.domains(), [{ domain: "acme.co.uk", status: "active", type: "domain", expiresAt: "2027-05-01T00:00:00Z" }]);
  assert.equal(await api.domain("other.com"), null);
});

test("hostinger: who runs the DNS falls back to the registration when the live check is busy", async () => {
  const api = createHostingerApi("good", { fetch: fakeHostinger({ propagationDown: true }).fetch });
  assert.deepEqual(await dnsProvider(api, "acme.co.uk"), { atHostinger: true, nameservers: ["ns1.dns-parking.com", "ns2.dns-parking.com"], registeredHere: true });
  const elsewhere = createHostingerApi("good", { fetch: fakeHostinger({ propagationDown: true, nameservers: ["a.ns.example.net", "b.ns.example.net"] }).fetch });
  assert.equal((await dnsProvider(elsewhere, "acme.co.uk")).atHostinger, false);
});

test("hostinger: other DNS edits (e.g. an email provider) are checked and can add a TXT without losing SPF", async () => {
  const fake = fakeHostinger();
  const api = createHostingerApi("good", { fetch: fake.fetch });
  const changes = readChanges({
    changes: [
      { action: "add", name: "@", type: "txt", values: ["google-site-verification=xyz"] },
      { action: "set", name: "mail", type: "CNAME", values: ["ghs.googlehosted.com"], ttl: 600 },
      { action: "remove", name: "@", type: "AAAA" },
    ],
  });
  assert.ok(Array.isArray(changes));
  const plan = changesPlan(changes);
  assert.deepEqual(plan.changes, ["TXT @: + google-site-verification=xyz", "CNAME mail: set to ghs.googlehosted.com", "AAAA @: removed"]);
  const { snapshotBefore } = await applyDnsPlan(api, "acme.co.uk", plan);
  assert.equal(snapshotBefore, 7);
  const zone = fake.zone();
  assert.deepEqual(find(zone, "@", "TXT"), ['"v=spf1 include:_spf.mail.hostinger.com ~all"', "google-site-verification=xyz"]);
  assert.deepEqual(find(zone, "mail", "CNAME"), ["ghs.googlehosted.com"]);
  assert.deepEqual(find(zone, "@", "AAAA"), []);

  assert.match(readChanges({ changes: [{ action: "set", name: "@", type: "NS", values: ["ns.evil.example"] }] }) as string, /can't change NS records/);
  assert.match(readChanges({ changes: [{ action: "set", name: "bad name!", type: "A", values: ["1.2.3.4"] }] }) as string, /isn't a valid record name/);
  assert.match(readChanges({ changes: [{ action: "add", name: "@", type: "TXT" }] }) as string, /Give the value/);
  assert.match(readChanges({ changes: [] }) as string, /List the changes/);
});
