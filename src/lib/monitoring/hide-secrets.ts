/**
 * Hides secrets in text that came from somewhere Baba doesn't control (a website's build log),
 * before it's shown in chat or read by Claude. Pure, so the unit tests can use it.
 */
import { redactText } from "./error-details";

const HIDDEN = "[hidden]";

/** Shapes that are secrets wherever they appear, whatever they're called. */
const SHAPES: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[hidden private key]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, HIDDEN], // AWS access key id
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, HIDDEN], // GitHub
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, HIDDEN],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, HIDDEN], // Slack
  [/\bAIza[0-9A-Za-z_-]{30,}/g, HIDDEN], // Google
  [/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, HIDDEN], // OpenAI and similar
  [/\bsb_secret_[A-Za-z0-9_-]{10,}/g, HIDDEN], // Supabase
  // A password inside an address: postgres://user:password@host
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${HIDDEN}@`],
  // A setting whose name says it's secret: STRIPE_SECRET_KEY=…, export DB_PASSWORD="…"
  [/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIALS?|PRIVATE)[A-Z0-9_]*\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s"',]+)/g, `$1${HIDDEN}`],
];

/**
 * True for a value worth hiding by its exact text. Ordinary words ("production"), numbers, yes/no
 * and plain web addresses aren't: hiding every "production" would make a build log unreadable.
 */
export function worthHiding(value: string) {
  const v = value.trim();
  if (v.length < 6) return false;
  if (/^(true|false|null|undefined)$/i.test(v)) return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return false;
  if (/^[A-Za-z]+$/.test(v) && v.length < 12) return false;
  if (/^https?:\/\/[^\s@/]+(\/[^\s@]*)?$/i.test(v) && !/[?&](key|token|secret|sig|signature|password|pass|pwd)=/i.test(v)) return false;
  return true;
}

/** Hides the given values (a project's own settings) and anything shaped like a key or password. */
export function hideSecrets(text: string, known: readonly string[] = []) {
  let out = text;
  // Longest first, so a value that contains another is hidden whole
  const values = [...new Set(known.map((v) => v.trim()).filter(worthHiding))].sort((a, b) => b.length - a.length);
  for (const value of values) out = out.split(value).join(HIDDEN);
  for (const [shape, replacement] of SHAPES) out = out.replace(shape, replacement);
  return redactText(out);
}
