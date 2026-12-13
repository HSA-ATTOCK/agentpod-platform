import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Marks a website form message as Baba's own test (sent by the link check), so the form service
 * saves it, deletes it straight away and tells nobody. Signed with a key derived from the server's
 * secret and tied to one site for 10 minutes, so a visitor can't make their message skip the
 * notifications or the rate limits.
 */

export const SITE_CHECK_HEADER = "x-baba-site-check";
const VALID_MS = 10 * 60_000;

const defaultSecret = () => process.env.SUPABASE_SECRET_KEY ?? "";
const sign = (slug: string, expires: number, secret: string) =>
  createHmac("sha256", createHmac("sha256", "baba-site-check").update(secret).digest()).update(`${slug}.${expires}`).digest("base64url");

export function siteCheckToken(slug: string, now = Date.now(), secret = defaultSecret()) {
  const expires = now + VALID_MS;
  return `${expires}.${sign(slug, expires, secret)}`;
}

export function verifySiteCheckToken(slug: string, token: string | null | undefined, now = Date.now(), secret = defaultSecret()) {
  if (!secret || !token) return false;
  const match = /^(\d{10,16})\.([\w-]{20,})$/.exec(token);
  if (!match) return false;
  const expires = Number(match[1]);
  if (expires < now || expires > now + VALID_MS) return false;
  const expected = Buffer.from(sign(slug, expires, secret));
  const given = Buffer.from(match[2]);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
