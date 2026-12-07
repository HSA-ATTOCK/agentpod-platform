import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { clientIp } from "../../src/lib/rate-limit";

const req = (headers: Record<string, string>) => new Request("https://app.test/", { headers });
afterEach(() => {
  delete process.env.TRUSTED_PROXY_HOPS;
  delete process.env.TRUST_X_REAL_IP;
});

test("one proxy: the entry the load balancer added", () => {
  assert.equal(clientIp(req({ "x-forwarded-for": "6.6.6.6, 1.2.3.4" })), "1.2.3.4");
});

test("CloudFront + load balancer: the visitor, not CloudFront's own address", () => {
  process.env.TRUSTED_PROXY_HOPS = "2";
  assert.equal(clientIp(req({ "x-forwarded-for": "6.6.6.6, 1.2.3.4, 130.176.0.1" })), "1.2.3.4");
  assert.equal(clientIp(req({ "x-forwarded-for": "1.2.3.4" })), "1.2.3.4");
});

test("a made-up x-real-ip is ignored unless the host sets it", () => {
  assert.equal(clientIp(req({ "x-real-ip": "9.9.9.9", "x-forwarded-for": "1.2.3.4" })), "1.2.3.4");
  process.env.TRUST_X_REAL_IP = "1";
  assert.equal(clientIp(req({ "x-real-ip": "9.9.9.9", "x-forwarded-for": "1.2.3.4" })), "9.9.9.9");
});

test("no header at all", () => {
  assert.equal(clientIp(req({})), "unknown");
});
