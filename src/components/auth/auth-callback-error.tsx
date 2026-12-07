"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { routes } from "@/config/routes";
import { resendVerificationEmail, type AuthResult } from "@/lib/auth/client";
import { authLinkErrorMessage, canResend } from "@/lib/auth/link-errors";
import { isValidEmail } from "@/lib/validation";

/**
 * Shows why an email or Google link didn't work (sent back from /auth/callback as ?error=<code>).
 * Only fixed messages are shown. For expired or other-device links it offers a fresh link.
 */
export function AuthCallbackError() {
  const code = useSearchParams().get("error");
  const message = authLinkErrorMessage(code);
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AuthResult | null>(null);
  if (!message) return null;

  async function resend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isValidEmail(email.trim())) {
      setFieldError("Enter the email address you signed up with.");
      return;
    }
    setFieldError(undefined);
    setLoading(true);
    setResult(await resendVerificationEmail(email));
    setLoading(false);
  }

  return (
    <div className="mb-4 space-y-3">
      <Alert variant="error">{message}</Alert>
      {canResend(code) && (
        <form noValidate onSubmit={resend} className="space-y-3 rounded-xl border border-border bg-surface-raised p-4">
          {result?.ok ? (
            <Alert variant="success">If that email still needs confirming, a new link is on its way. Check your spam folder too.</Alert>
          ) : (
            <>
              {result && !result.ok && <Alert variant="error">{result.error}</Alert>}
              <Input
                id="resend-email"
                type="email"
                label="Email for a new confirmation link"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                error={fieldError}
              />
              <Button type="submit" variant="secondary" fullWidth loading={loading} loadingText="Sending…">
                Send a new link
              </Button>
            </>
          )}
          <p className="text-xs text-subtle">
            Resetting your password?{" "}
            <Link href={routes.forgotPassword} className="text-muted hover:text-accent">
              Request a new reset link
            </Link>
          </p>
        </form>
      )}
    </div>
  );
}
