import "server-only";
import type { AppContext } from "@/lib/data/context";
import { rateLimitedShared } from "@/lib/rate-limit";
import { get } from "./import";
import { pageReport } from "./page-report";

/**
 * read_web_page: opens one public web address from Baba's server and returns its text. Baba's
 * sandbox can't reach websites (its network only allows package registries, so nothing it reads
 * can be sent out from code it runs), and web_fetch follows that rule, so Baba reads pages here.
 * Same safety as website_import: public addresses on ports 80/443 only, checked at connection time
 * and after every redirect; size and time limits.
 */

const MAX_BYTES = 5 * 1024 * 1024;
const TIME_MS = 25_000;

export async function readWebPage(ctx: AppContext, rawUrl: string) {
  const raw = rawUrl.trim();
  if (!raw) return { text: "Give the address to read, e.g. https://example.com/pricing.", isError: true };
  // "example.com/x" and "localhost:3200" have no scheme yet; "file:", "data:" and the like keep theirs (and are refused)
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^(file|data|javascript|mailto|ftp|blob):/i.test(raw) ? raw : `https://${raw}`;
  const wait = await rateLimitedShared(`read-page:${ctx.workspace.id}`, 200, 60 * 60_000);
  if (wait) return { text: `Too many pages read this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, isError: true };
  try {
    const page = await get(url, MAX_BYTES, Date.now() + TIME_MS);
    return { text: pageReport(page, url), isError: false };
  } catch (error) {
    const message = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : "no answer";
    // Baba's own safety refusals (private network, odd ports, passwords in the address) need no guessing
    const refused = /^(Only |That address (points|is Baba)|Addresses with a password|Invalid URL)/.test(message);
    return { text: `Couldn't read ${url}: ${message.replace(/\.?$/, ".")}${refused ? "" : " The address may be wrong, the site down, or it refuses automated reads."}`, isError: true };
  }
}
