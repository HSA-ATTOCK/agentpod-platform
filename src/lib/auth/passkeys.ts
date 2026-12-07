"use client";

import { getSupabaseBrowser } from "@/lib/supabase/client";
import { passkeyErrorMessage } from "./passkey-errors";

/**
 * Passkeys: sign in with Face ID, Touch ID, a fingerprint, Windows Hello or a security key instead of a
 * password. Supabase Auth stores the passkeys and checks them (Authentication → Passkeys must be on).
 * A passkey replaces the password only: with two-step verification on, the authenticator code is still asked.
 */

export type PasskeyResult = { ok: true } | { ok: false; error: string | null };

export type Passkey = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

/** The browser can use passkeys at all. */
export function passkeysSupported() {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && window.isSecureContext;
}

/** The browser can offer passkeys in the email box's autofill list. */
export async function passkeyAutofillSupported() {
  if (!passkeysSupported()) return false;
  const check = (PublicKeyCredential as unknown as { isConditionalMediationAvailable?: () => Promise<boolean> }).isConditionalMediationAvailable;
  return check ? await check.call(PublicKeyCredential).catch(() => false) : false;
}

/** Shows the device's passkey prompt (or, with `autofill`, waits for a pick from the email box's list). */
export async function signInWithPasskey(options: { autofill?: boolean; signal?: AbortSignal } = {}): Promise<PasskeyResult> {
  try {
    const { error } = await getSupabaseBrowser().auth.signInWithPasskey({
      options: { ...(options.autofill ? { mediation: "conditional" as const } : {}), ...(options.signal ? { signal: options.signal } : {}) },
    });
    return error ? { ok: false, error: passkeyErrorMessage(error, "sign-in") } : { ok: true };
  } catch (error) {
    return { ok: false, error: passkeyErrorMessage(error, "sign-in") };
  }
}

/** Adds a passkey on this device for the signed-in person. */
export async function addPasskey(): Promise<PasskeyResult> {
  try {
    const { error } = await getSupabaseBrowser().auth.registerPasskey();
    return error ? { ok: false, error: passkeyErrorMessage(error, "add") } : { ok: true };
  } catch (error) {
    return { ok: false, error: passkeyErrorMessage(error, "add") };
  }
}

export async function listPasskeys(): Promise<{ passkeys: Passkey[] } | { error: string }> {
  const { data, error } = await getSupabaseBrowser().auth.passkey.list();
  if (error) return { error: error.code === "passkey_disabled" ? "disabled" : (passkeyErrorMessage(error, "add") ?? "Couldn't load your passkeys.") };
  return {
    passkeys: (data ?? []).map((p) => ({
      id: p.id,
      name: p.friendly_name || "Passkey",
      createdAt: p.created_at,
      lastUsedAt: p.last_used_at ?? null,
    })),
  };
}

export async function removePasskey(id: string): Promise<PasskeyResult> {
  const { error } = await getSupabaseBrowser().auth.passkey.delete({ passkeyId: id });
  return error ? { ok: false, error: "Couldn't remove that passkey. Please try again." } : { ok: true };
}

export async function renamePasskey(id: string, name: string): Promise<PasskeyResult> {
  const { error } = await getSupabaseBrowser().auth.passkey.update({ passkeyId: id, friendlyName: name.trim().slice(0, 120) });
  return error ? { ok: false, error: "Couldn't rename that passkey. Please try again." } : { ok: true };
}
