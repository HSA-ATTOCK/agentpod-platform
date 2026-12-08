"use client";

import { getSupabaseBrowser } from "@/lib/supabase/client";
import { passkeyErrorMessage } from "./passkey-errors";

export { showAutofillError } from "./passkey-errors";

/**
 * Passkeys: sign in with Face ID, Touch ID, a fingerprint, Windows Hello or a security key instead of a
 * password. Supabase Auth stores the passkeys and checks them (Authentication → Passkeys must be on).
 * A passkey replaces the password only: with two-step verification on, the authenticator code is still asked.
 */

export type PasskeyResult = { ok: true } | { ok: false; error: string | null; code?: string };

const errorCode = (error: unknown) => (error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : undefined);

export type Passkey = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

/** The browser can use passkeys at all. */
export function passkeysSupported() {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && window.isSecureContext;
}

/** The device has its own fingerprint / face / PIN unlock that can hold a passkey (most phones and laptops). */
export async function deviceHasBuiltInPasskeys() {
  if (!passkeysSupported()) return false;
  return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
}

const ON_DEVICE_KEY = "baba:passkey-on-device";
/** Remembers that this device has a Baba passkey (added or used here), so sign-in can offer it first. */
export function rememberPasskeyOnDevice() {
  try {
    window.localStorage.setItem(ON_DEVICE_KEY, "1");
  } catch {
    // Private browsing: nothing to remember
  }
}
export function passkeyOnDevice() {
  try {
    return window.localStorage.getItem(ON_DEVICE_KEY) === "1";
  } catch {
    return false;
  }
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
    if (error) return { ok: false, error: passkeyErrorMessage(error, "sign-in"), code: errorCode(error) };
    rememberPasskeyOnDevice();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: passkeyErrorMessage(error, "sign-in"), code: errorCode(error) };
  }
}

/** Adds a passkey on this device for the signed-in person. */
export async function addPasskey(): Promise<PasskeyResult> {
  try {
    const { error } = await getSupabaseBrowser().auth.registerPasskey();
    if (error) return { ok: false, error: passkeyErrorMessage(error, "add") };
    rememberPasskeyOnDevice();
    return { ok: true };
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
