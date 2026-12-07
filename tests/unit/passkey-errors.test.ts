import assert from "node:assert/strict";
import { test } from "node:test";
import { passkeyErrorMessage } from "../../src/lib/auth/passkey-errors";

test("closing the passkey prompt says nothing on sign-in, but explains on add", () => {
  const cancelled = { name: "WebAuthnError", code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY", cause: { name: "NotAllowedError" } };
  assert.equal(passkeyErrorMessage(cancelled, "sign-in"), null);
  assert.match(passkeyErrorMessage(cancelled, "add") ?? "", /No passkey was added/);
  assert.equal(passkeyErrorMessage({ code: "ERROR_CEREMONY_ABORTED" }, "sign-in"), null);
});

test("Supabase passkey errors become plain English", () => {
  assert.match(passkeyErrorMessage({ code: "passkey_disabled" }, "sign-in") ?? "", /aren't switched on/);
  assert.match(passkeyErrorMessage({ code: "webauthn_credential_not_found" }, "sign-in") ?? "", /isn't linked/);
  assert.match(passkeyErrorMessage({ code: "webauthn_challenge_expired" }, "sign-in") ?? "", /too long/);
  assert.match(passkeyErrorMessage({ code: "webauthn_credential_exists" }, "add") ?? "", /already has a passkey/);
  assert.match(passkeyErrorMessage({ name: "InvalidStateError" }, "add") ?? "", /already has a passkey/);
  assert.match(passkeyErrorMessage({ code: "ERROR_INVALID_RP_ID" }, "sign-in") ?? "", /web address/);
});

test("unknown errors still say something", () => {
  assert.match(passkeyErrorMessage({ message: "boom" }, "sign-in") ?? "", /boom/);
  assert.match(passkeyErrorMessage({}, "add") ?? "", /Something went wrong/);
  assert.equal(passkeyErrorMessage(null, "add"), null);
});
