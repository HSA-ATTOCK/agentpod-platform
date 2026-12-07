/**
 * Why a sign-in / email link didn't work. Only these codes travel in the address
 * (/sign-in?error=…), so nobody can make the page show text of their own.
 */
export const AUTH_LINK_ERRORS = {
  expired: "That email link has expired or was already used. If you already confirmed your email, just sign in. Otherwise send yourself a new link below.",
  other_device:
    "Open the link on the same device and browser you signed up on, or just sign in: your email may already be confirmed. You can also send yourself a new link below.",
  cancelled: "Google sign-in was cancelled. Try again, or use your email and password.",
  failed: "That link didn't work. Please try again.",
} as const;

export type AuthLinkError = keyof typeof AUTH_LINK_ERRORS;

export function authLinkErrorMessage(code: string | null): string | null {
  if (!code) return null;
  return Object.hasOwn(AUTH_LINK_ERRORS, code) ? AUTH_LINK_ERRORS[code as AuthLinkError] : AUTH_LINK_ERRORS.failed;
}

/** Codes where sending a fresh confirmation email can help. */
export function canResend(code: string | null) {
  return code === "expired" || code === "other_device";
}
