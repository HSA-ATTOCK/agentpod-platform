import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { routes } from "@/config/routes";
import type { AuthLinkError } from "@/lib/auth/link-errors";
import { safeNext } from "@/lib/auth/safe-next";
import { publicUrl } from "@/lib/origin";
import { getSupabaseServer } from "@/lib/supabase/server";

const OTP_TYPES: readonly EmailOtpType[] = ["recovery", "signup", "invite", "magiclink", "email_change", "email"];

/**
 * GET /auth/callback — where people land after verifying their email, signing in with Google,
 * or opening a password-reset link.
 *   ?code=…                   (normal links and Google) swapped for a session cookie
 *   ?token_hash=…&type=…      (links Baba sends itself, e.g. a reset sent by an administrator)
 * Then continues to `next`. A password-reset link always ends on the "set a new password" page.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  let next = safeNext(url.searchParams.get("next"));

  let failure: AuthLinkError | null = null;
  if (code) {
    const supabase = await getSupabaseServer();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(publicUrl(request, next));
    console.error("[auth/callback]", error.code ?? "", error.message);
    // The link was opened in a different browser or device from the one that asked for it
    failure = error.code === "pkce_code_verifier_not_found" || /code verifier/i.test(error.message) ? "other_device" : "expired";
  } else if (tokenHash && type && OTP_TYPES.includes(type)) {
    const supabase = await getSupabaseServer();
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (!error) {
      if (type === "recovery") next = routes.resetPassword;
      return NextResponse.redirect(publicUrl(request, next));
    }
    console.error("[auth/callback]", error.code ?? "", error.message);
    failure = "expired";
  } else {
    const providerError = url.searchParams.get("error");
    const providerCode = url.searchParams.get("error_code");
    if (providerCode === "otp_expired") failure = "expired";
    else if (providerError === "access_denied" && !providerCode) failure = "cancelled";
    else if (providerError) failure = "failed";
    else failure = "expired";
  }

  const failed = publicUrl(request, routes.signIn);
  failed.searchParams.set("error", failure);
  return NextResponse.redirect(failed);
}
