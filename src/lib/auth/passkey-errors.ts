/**
 * Plain-English messages for passkey (Face ID / fingerprint / Windows Hello) errors.
 * Returns null when nothing needs saying (the person closed the prompt themselves).
 */
export function passkeyErrorMessage(error: unknown, action: "sign-in" | "add"): string | null {
  if (!error || typeof error !== "object") return null;
  const e = error as { code?: unknown; name?: unknown; message?: unknown; cause?: { name?: unknown } };
  const code = typeof e.code === "string" ? e.code : "";
  const name = typeof e.cause?.name === "string" ? e.cause.name : typeof e.name === "string" ? e.name : "";
  const message = typeof e.message === "string" ? e.message : "";

  // Another passkey prompt replaced this one, or the person cancelled / let it time out
  if (code === "ERROR_CEREMONY_ABORTED" || name === "AbortError") return null;
  if (name === "NotAllowedError") {
    return action === "add" ? "No passkey was added. Try again when you're ready." : null;
  }

  switch (code) {
    case "passkey_disabled":
      return "Passkeys aren't switched on for Baba yet. Use your email and password for now.";
    case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
    case "webauthn_credential_exists":
      return "This device already has a passkey for your account.";
    case "webauthn_credential_not_found":
      return "That passkey isn't linked to a Baba account any more. Sign in with your email and password, then add a new passkey in Profile.";
    case "webauthn_challenge_expired":
    case "webauthn_challenge_not_found":
      return "That took too long. Please try again.";
    case "webauthn_verification_failed":
      return "Your passkey couldn't be checked. Please try again.";
    case "too_many_passkeys":
      return "You already have the most passkeys allowed. Remove one you no longer use, then try again.";
    case "email_not_confirmed":
      return "Please verify your email first. Check your inbox for the link we sent.";
    case "user_banned":
      return "This account can't sign in right now. Contact your administrator.";
    case "over_request_rate_limit":
      return "Too many attempts. Please wait a minute and try again.";
    case "ERROR_INVALID_DOMAIN":
    case "ERROR_INVALID_RP_ID":
      return "Passkeys aren't set up for this web address yet. Use your email and password for now.";
    case "ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT":
    case "ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT":
      return "This device or security key can't hold a passkey. Try your phone or computer's built-in one.";
  }
  if (name === "InvalidStateError") return "This device already has a passkey for your account.";
  if (name === "SecurityError") return "Passkeys aren't set up for this web address yet. Use your email and password for now.";
  return message ? `Passkey ${action === "add" ? "couldn't be added" : "sign-in didn't work"}: ${message}` : "Something went wrong. Please try again.";
}

/** Error codes that only happen after the person picked a passkey (so they're worth showing). */
const AFTER_PICK = new Set(["webauthn_credential_not_found", "webauthn_verification_failed", "webauthn_challenge_expired", "webauthn_challenge_not_found", "email_not_confirmed", "user_banned", "over_request_rate_limit"]);

/**
 * The quiet passkey suggestions in the email box start on their own when the page opens. Their
 * errors are shown only when the person actually picked a passkey; anything before that (passkeys
 * switched off, a network hiccup) would be an error message nobody asked for.
 */
export function showAutofillError(result: { ok: boolean; error?: string | null; code?: string }) {
  return !result.ok && Boolean(result.error) && Boolean(result.code && AFTER_PICK.has(result.code));
}
