import assert from "node:assert/strict";
import { test } from "node:test";
import { isPushEndpoint } from "../../src/lib/push/endpoint";

test("accepts the real push services (Android, iPhone, Firefox, Windows)", () => {
  for (const url of [
    "https://fcm.googleapis.com/fcm/send/abc:123",
    "https://web.push.apple.com/QGx3abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ]) {
    assert.equal(isPushEndpoint(url), true, url);
  }
});

test("refuses anything else, so the server can't be pointed at other sites", () => {
  for (const url of [
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
    "https://evil.com/?fcm.googleapis.com",
    "https://fcm.googleapis.com.evil.com/x",
    "https://push.apple.com.evil.com/x",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/x",
    "not a url",
    `https://fcm.googleapis.com/${"a".repeat(1000)}`,
    42,
    null,
  ]) {
    assert.equal(isPushEndpoint(url), false, String(url));
  }
});
