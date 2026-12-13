import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEmailRecords, detectProvider, emailRecordsText, spfLookupCount, type DnsFacts } from "../../src/lib/domains/email-records";

const GOOGLE_MX = ["aspmx.l.google.com", "alt1.aspmx.l.google.com"];
const facts = (over: Partial<DnsFacts>): DnsFacts => ({
  domain: "annsbakery.co.uk",
  mx: GOOGLE_MX,
  txt: ["v=spf1 include:_spf.google.com ~all", "google-site-verification=abc"],
  dmarc: ["v=DMARC1; p=quarantine; rua=mailto:me@annsbakery.co.uk"],
  dkim: [{ selector: "google", txt: ["v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA"] }],
  spfLookups: 4,
  ...over,
});
const byName = (r: ReturnType<typeof checkEmailRecords>, name: string) => r.checks.find((c) => c.name === name)!;

test("detectProvider knows the common email providers from MX", () => {
  assert.equal(detectProvider(GOOGLE_MX)?.name, "Google Workspace");
  assert.equal(detectProvider(["smtp.google.com"])?.name, "Google Workspace");
  assert.equal(detectProvider(["annsbakery-co-uk.mail.protection.outlook.com"])?.name, "Microsoft 365");
  assert.equal(detectProvider(["mx.zoho.eu", "mx2.zoho.eu"])?.name, "Zoho Mail");
  assert.equal(detectProvider(["mx1.hostinger.com"])?.name, "Hostinger Email");
  assert.equal(detectProvider(["MX.ZOHO.COM."])?.name, "Zoho Mail");
  assert.equal(detectProvider(["mail.annsbakery.co.uk"]), null);
  assert.equal(detectProvider([]), null);
});

test("all good: every check passes", () => {
  const r = checkEmailRecords(facts({}));
  assert.equal(r.provider, "Google Workspace");
  assert.deepEqual(r.checks.map((c) => [c.name, c.status]), [["Receiving email (MX)", "ok"], ["SPF", "ok"], ["DKIM", "ok"], ["DMARC", "ok"]]);
  assert.ok(r.checks.every((c) => !c.fix));
});

test("SPF: missing, duplicated, open to anyone, missing the provider, too many lookups", () => {
  const missing = byName(checkEmailRecords(facts({ txt: ["google-site-verification=abc"] })), "SPF");
  assert.equal(missing.status, "bad");
  assert.deepEqual(missing.fix, { type: "TXT", name: "@", value: "v=spf1 include:_spf.google.com ~all" });

  const two = byName(checkEmailRecords(facts({ txt: ["v=spf1 include:_spf.google.com ~all", "v=spf1 include:servers.mcsv.net -all"] })), "SPF");
  assert.equal(two.status, "bad");
  assert.match(two.summary, /2 SPF records/);
  assert.deepEqual(two.fix, { type: "TXT", name: "@", value: "v=spf1 include:_spf.google.com include:servers.mcsv.net ~all", replaces: true });

  const open = byName(checkEmailRecords(facts({ txt: ["v=spf1 include:_spf.google.com +all"] })), "SPF");
  assert.equal(open.status, "bad");
  assert.match(open.summary, /anyone/);
  assert.equal(open.fix?.value, "v=spf1 include:_spf.google.com ~all");

  // A bare "all" means "+all"
  const bare = byName(checkEmailRecords(facts({ txt: ["v=spf1 include:_spf.google.com all"] })), "SPF");
  assert.equal(bare.status, "bad");
  assert.equal(bare.fix?.value, "v=spf1 include:_spf.google.com ~all");

  const noAll = byName(checkEmailRecords(facts({ txt: ["v=spf1 include:_spf.google.com"] })), "SPF");
  assert.equal(noAll.status, "warn");
  assert.equal(noAll.fix?.value, "v=spf1 include:_spf.google.com ~all");

  const noProvider = byName(checkEmailRecords(facts({ txt: ["v=spf1 include:servers.mcsv.net -all"] })), "SPF");
  assert.equal(noProvider.status, "warn");
  assert.match(noProvider.summary, /Google Workspace/);
  assert.equal(noProvider.fix?.value, "v=spf1 include:servers.mcsv.net include:_spf.google.com -all");

  const tooMany = byName(checkEmailRecords(facts({ spfLookups: 12 })), "SPF");
  assert.equal(tooMany.status, "bad");
  assert.match(tooMany.summary, /12 DNS lookups/);

  // Unknown provider: a general record and no guessing at includes
  const unknown = byName(checkEmailRecords(facts({ mx: ["mail.annsbakery.co.uk"], txt: [] })), "SPF");
  assert.equal(unknown.fix?.value, "v=spf1 mx ~all");
});

test("DKIM and DMARC", () => {
  const noKey = byName(checkEmailRecords(facts({ dkim: [{ selector: "google", txt: [] }] })), "DKIM");
  assert.equal(noKey.status, "bad");
  assert.match(noKey.summary, /Google Admin/);
  const revoked = byName(checkEmailRecords(facts({ dkim: [{ selector: "google", txt: ["v=DKIM1; p="] }] })), "DKIM");
  assert.equal(revoked.status, "warn");
  const unknown = byName(checkEmailRecords(facts({ mx: ["mail.annsbakery.co.uk"], dkim: [{ selector: "default", txt: [] }] })), "DKIM");
  assert.equal(unknown.status, "warn");
  assert.match(unknown.summary, /checked: default/);

  const noDmarc = byName(checkEmailRecords(facts({ dmarc: [] })), "DMARC");
  assert.equal(noDmarc.status, "bad");
  assert.deepEqual(noDmarc.fix, { type: "TXT", name: "_dmarc", value: "v=DMARC1; p=none" });
  const none = byName(checkEmailRecords(facts({ dmarc: ["v=DMARC1; p=none"] })), "DMARC");
  assert.equal(none.status, "warn");
  assert.match(none.summary, /p=quarantine/);
  assert.equal(byName(checkEmailRecords(facts({ dmarc: ["v=DMARC1; p=reject", "v=DMARC1; p=none"] })), "DMARC").status, "bad");
  assert.equal(byName(checkEmailRecords(facts({ dmarc: ["v=DMARC1; rua=mailto:x@y.z"] })), "DMARC").status, "bad");
  assert.equal(byName(checkEmailRecords(facts({ dmarc: ["v=DMARC1; p=maybe"] })), "DMARC").status, "bad");
  assert.equal(byName(checkEmailRecords(facts({ dmarc: ["v=DMARC1; p=reject; pct=50"] })), "DMARC").status, "ok");
});

test("a domain that doesn't use email is told how to lock it down", () => {
  const r = checkEmailRecords(facts({ mx: [], txt: [], dmarc: [], dkim: [] }));
  assert.equal(byName(r, "Receiving email (MX)").status, "warn");
  assert.equal(byName(r, "SPF").fix?.value, "v=spf1 -all");
  assert.equal(byName(r, "DMARC").fix?.value, "v=DMARC1; p=reject");
  assert.equal(r.checks.find((c) => c.name === "DKIM"), undefined);
  // A lookup that failed is not the same as "no records"
  assert.match(byName(checkEmailRecords(facts({ mx: null })), "Receiving email (MX)").summary, /couldn't be looked up/i);
});

test("spfLookupCount follows includes and redirects, counting each DNS lookup", async () => {
  const dns: Record<string, string[]> = {
    "annsbakery.co.uk": ["v=spf1 include:_spf.google.com include:servers.mcsv.net a mx ~all"],
    "_spf.google.com": ["v=spf1 include:_netblocks.google.com include:_netblocks2.google.com ~all"],
    "_netblocks.google.com": ["v=spf1 ip4:35.190.247.0/24 ~all"],
    "_netblocks2.google.com": ["v=spf1 ip6:2001:4860:4000::/36 ~all"],
    "servers.mcsv.net": ["v=spf1 redirect=spf.mandrillapp.com"],
    "spf.mandrillapp.com": ["v=spf1 ip4:198.2.128.0/24 ~all"],
  };
  const txt = async (name: string) => dns[name] ?? [];
  assert.equal(await spfLookupCount("annsbakery.co.uk", txt), 7);
  // A loop stops instead of running forever
  const loop = { "a.test": ["v=spf1 include:b.test ~all"], "b.test": ["v=spf1 include:a.test ~all"] } as Record<string, string[]>;
  assert.ok((await spfLookupCount("a.test", async (n) => loop[n] ?? [])) > 10);
});

test("emailRecordsText: plain steps with the exact records", () => {
  const text = emailRecordsText(checkEmailRecords(facts({ txt: [], dmarc: [] })), "annsbakery.co.uk");
  assert.match(text, /^Email records for annsbakery\.co\.uk \(email by Google Workspace\):/);
  assert.match(text, /- SPF: Problem\. /);
  assert.match(text, /Fix: add a TXT record, name "@", value "v=spf1 include:_spf\.google\.com ~all"/);
  assert.match(text, /Fix: add a TXT record, name "_dmarc", value "v=DMARC1; p=none"/);
  assert.match(text, /- DKIM: OK\. /);
  assert.match(text, /where the domain's DNS is managed/);
  const replace = emailRecordsText(checkEmailRecords(facts({ txt: ["v=spf1 a ~all", "v=spf1 mx ~all"] })), "annsbakery.co.uk");
  assert.match(replace, /Fix: replace the SPF records with ONE TXT record, name "@", value "v=spf1 a mx include:_spf\.google\.com ~all"/);
});
