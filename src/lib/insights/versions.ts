/**
 * Which app version an error last happened on, for Admin → Errors' "Resolve all from older versions".
 * Every recorded error has an "App" detail like "https://… · version e927f217eeed · production".
 */

type Details = Record<string, unknown> | null | undefined;

export function errorVersion(details: Details): string | null {
  const app = details?.App;
  if (typeof app !== "string") return null;
  return /· version (\S+)/.exec(app)?.[1] ?? null;
}

/** A version we can compare against (a local build says "dev"). */
export function knownVersion(version: string | undefined | null): version is string {
  return Boolean(version) && version !== "dev";
}

/** Open errors whose latest occurrence was on another version than the one running now. */
export function olderVersionFingerprints(
  rows: readonly { fingerprint: string; resolved_at: string | null; last_details: Details }[],
  current: string | undefined | null,
): string[] {
  if (!knownVersion(current)) return [];
  return rows
    .filter((row) => {
      const version = row.resolved_at ? null : errorVersion(row.last_details);
      return version !== null && version !== current;
    })
    .map((row) => row.fingerprint);
}
