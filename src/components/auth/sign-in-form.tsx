"use client";

import { Fingerprint } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { routes } from "@/config/routes";
import { needsTwoFactor, signInWithPassword, type AuthResult } from "@/lib/auth/client";
import { passkeyAutofillSupported, passkeyOnDevice, passkeysSupported, showAutofillError, signInWithPasskey } from "@/lib/auth/passkeys";
import { safeNext } from "@/lib/auth/safe-next";
import { isValidEmail } from "@/lib/validation";
import { AuthDivider } from "./auth-divider";
import { GoogleButton } from "./google-button";

type Errors = { email?: string; password?: string };

function validate(email: string, password: string): Errors {
  const errors: Errors = {};
  if (!email.trim()) errors.email = "Enter your email address.";
  else if (!isValidEmail(email)) errors.email = "Enter a valid email address.";
  if (!password) errors.password = "Enter your password.";
  return errors;
}

export function SignInForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AuthResult | null>(null);
  const [canUsePasskey, setCanUsePasskey] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  // This device has used or added a Baba passkey before (otherwise explain how to get one)
  const [knownDevice, setKnownDevice] = useState(true);
  const [passkeyHelp, setPasskeyHelp] = useState(false);
  const autofillRef = useRef<AbortController | null>(null);

  /** Signed in (password or passkey): on to the app, via the authenticator code when two-step verification is on. */
  async function continueSignedIn() {
    const next = safeNext(new URLSearchParams(window.location.search).get("next"));
    // Full page load so every server page sees the new session cookie
    window.location.assign((await needsTwoFactor()) ? `${routes.twoFactor}?next=${encodeURIComponent(next)}` : next);
  }
  const continueRef = useRef(continueSignedIn);
  useEffect(() => {
    continueRef.current = continueSignedIn;
  });

  // Passkeys: show the button where the device has them, and offer saved passkeys in the email box's
  // suggestions (Chrome, Safari, Edge). Picking one there signs straight in.
  useEffect(() => {
    if (!passkeysSupported()) return;
    let cancelled = false;
    const controller = new AbortController();
    autofillRef.current = controller;
    void (async () => {
      if (cancelled) return;
      setCanUsePasskey(true);
      setKnownDevice(passkeyOnDevice());
      if (!(await passkeyAutofillSupported()) || cancelled) return;
      const response = await signInWithPasskey({ autofill: true, signal: controller.signal });
      if (cancelled || controller.signal.aborted) return;
      if (response.ok) {
        setPasskeyLoading(true);
        await continueRef.current();
      } else if (!response.ok && response.code === "passkey_disabled") {
        // Passkeys are off for Baba: don't offer a button that can't work
        setCanUsePasskey(false);
      } else if (!response.ok && response.error && showAutofillError(response)) {
        setResult({ ok: false, error: response.error });
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  async function handlePasskey() {
    setResult(null);
    // Only one passkey prompt at a time: stop the email-box suggestions first
    autofillRef.current?.abort();
    setPasskeyLoading(true);
    const response = await signInWithPasskey();
    if (response.ok) {
      await continueSignedIn();
      return;
    }
    setPasskeyLoading(false);
    if (response.error) setResult({ ok: false, error: response.error });
    // Closed the prompt (often Chrome's "scan a QR code" window, shown when this device has no passkey yet)
    else setPasskeyHelp(true);
  }

  // Re-check a single field when the user leaves it
  function handleBlur(field: keyof Errors) {
    const fieldErrors = validate(email, password);
    setErrors((prev) => ({ ...prev, [field]: fieldErrors[field] }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResult(null);

    const nextErrors = validate(email, password);
    setErrors(nextErrors);
    const firstInvalid = (["email", "password"] as const).find((f) => nextErrors[f]);
    if (firstInvalid) {
      document.getElementById(firstInvalid)?.focus();
      return;
    }

    setLoading(true);
    const response = await signInWithPassword(email, password);
    if (response.ok) {
      await continueSignedIn();
      return;
    }
    setResult(response);
    setLoading(false);
  }

  return (
    <>
      <GoogleButton onResult={setResult} />
      {canUsePasskey && (
        <Button
          type="button"
          variant="secondary"
          fullWidth
          onClick={() => void handlePasskey()}
          loading={passkeyLoading}
          loadingText="Waiting for your passkey…"
          className="mt-3 h-11"
        >
          <Fingerprint aria-hidden="true" className="size-4" />
          Sign in with a passkey
        </Button>
      )}
      {canUsePasskey && (passkeyHelp || !knownDevice) && (
        <p role={passkeyHelp ? "status" : undefined} className="mt-2 text-center text-xs text-muted">
          {passkeyHelp ? "No passkey on this device yet? " : "First time? "}
          Sign in with your email and password once, then tap <span className="font-medium text-foreground">Set up</span> on the
          fingerprint offer (or Profile → Passkeys). After that, this button uses your fingerprint or face.
        </p>
      )}
      <AuthDivider label="or continue with email" />

      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        {result && !result.ok && <Alert variant="error">{result.error}</Alert>}

        <Input
          id="email"
          type="email"
          label="Work email"
          placeholder="name@company.com"
          autoComplete="email webauthn"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onBlur={() => handleBlur("email")}
          error={errors.email}
        />

        <PasswordInput
          id="password"
          label="Password"
          placeholder="••••••••"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onBlur={() => handleBlur("password")}
          error={errors.password}
          labelAction={
            <Link
              href={routes.forgotPassword}
              className="text-xs text-muted transition-colors hover:text-accent"
            >
              Forgot password?
            </Link>
          }
        />

        <Button type="submit" fullWidth loading={loading} loadingText="Signing in…" className="mt-2 h-11">
          Sign in
        </Button>
      </form>
    </>
  );
}
