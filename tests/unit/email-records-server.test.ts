import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppContext } from "../../src/lib/data/context";
import { checkDomainEmail, cleanEmailDomain, lookupEmailRecords, type Dns } from "../../src/lib/domains/email-records-server";

const fakeDns = (records: Record<string, string[]>, mx: Record<string, string[]>, asked: string[] = []): Dns => ({
  mx: async (name) => {
    asked.push(`MX ${name}`);
    return mx[name] ?? [];
  },
  txt: async (name) => {
    asked.push(`TXT ${name}`);
    return records[name] ?? [];
  },
});
const ctx = { workspace: { id: "ws-email-test" } } as unknown as AppContext;

test("cleanEmailDomain takes what people paste", () => {
  assert.equal(cleanEmailDomain(" https://www.AnnsBakery.co.uk/contact?x=1 "), "annsbakery.co.uk");
  assert.equal(cleanEmailDomain("ann@annsbakery.co.uk"), "annsbakery.co.uk");
  assert.equal(cleanEmailDomain("mail.annsbakery.co.uk."), "mail.annsbakery.co.uk");
  assert.equal(cleanEmailDomain("annsbakery.co.uk:443"), "annsbakery.co.uk");
});

test("lookupEmailRecords asks for the provider's DKIM names (and the user's), not every common one", async () => {
  const asked: string[] = [];
  const facts = await lookupEmailRecords(
    "annsbakery.co.uk",
    ["k1"],
    fakeDns({ "annsbakery.co.uk": ["v=spf1 include:_spf.google.com ~all"], "_spf.google.com": ["v=spf1 ip4:1.2.3.0/24 ~all"], "_dmarc.annsbakery.co.uk": ["v=DMARC1; p=none"] }, { "annsbakery.co.uk": ["aspmx.l.google.com"] }, asked),
  );
  assert.deepEqual(facts.dkim.map((d) => d.selector), ["google", "k1"]);
  assert.equal(facts.spfLookups, 1);
  assert.ok(asked.includes("TXT google._domainkey.annsbakery.co.uk"));
  assert.ok(!asked.includes("TXT selector1._domainkey.annsbakery.co.uk"));
  // Unknown provider: the common names are tried
  const other = await lookupEmailRecords("x.test", [], fakeDns({}, { "x.test": ["mail.x.test"] }));
  assert.ok(other.dkim.length > 3);
  // A failed MX lookup is "unknown", not "no email"
  const broken: Dns = { mx: async () => Promise.reject(Object.assign(new Error("x"), { code: "ETIMEOUT" })), txt: async () => [] };
  assert.equal((await lookupEmailRecords("x.test", [], broken)).mx, null);
});

test("checkDomainEmail: plain report, bad input and unknown domains refused", async () => {
  const dns = fakeDns({ "annsbakery.co.uk": ["v=spf1 include:_spf.google.com ~all"], "google._domainkey.annsbakery.co.uk": ["v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIB"] }, { "annsbakery.co.uk": ["aspmx.l.google.com"] });
  const r = await checkDomainEmail(ctx, { domain: "www.annsbakery.co.uk", selectors: "google._domainkey, bad selector!" }, dns);
  assert.equal(r.domain, "annsbakery.co.uk");
  assert.deepEqual(r.result.checks.map((c) => c.status), ["ok", "ok", "ok", "bad"]);
  assert.match(r.text, /Fix: add a TXT record, name "_dmarc", value "v=DMARC1; p=none"/);
  await assert.rejects(checkDomainEmail(ctx, { domain: "not a domain" }, dns), /Give a domain name/);
  await assert.rejects(checkDomainEmail(ctx, { domain: "localhost" }, dns), /Give a domain name/);
  await assert.rejects(checkDomainEmail(ctx, { domain: "nothing-here.test" }, dns), /has no DNS records/);
  const down: Dns = { mx: async () => [], txt: async () => Promise.reject(new Error("timeout")) };
  await assert.rejects(checkDomainEmail(ctx, { domain: "annsbakery.co.uk" }, down), /didn't answer/);
});
