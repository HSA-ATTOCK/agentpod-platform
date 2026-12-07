import { connection } from "next/server";

/**
 * GET /.well-known/assetlinks.json — proves to Android that the Baba app in Google Play is ours,
 * so it opens full screen without a browser bar (a "Trusted Web Activity", see docs/APP_STORES.md).
 * Set ANDROID_PACKAGE_NAME (e.g. com.baba.app) and ANDROID_SHA256_FINGERPRINTS (the app signing
 * key's SHA-256 from Play Console, several separated by commas). Without them the list is empty.
 */
export async function GET() {
  await connection(); // read the settings when asked, not when the app is built
  const packageName = process.env.ANDROID_PACKAGE_NAME?.trim();
  const fingerprints = (process.env.ANDROID_SHA256_FINGERPRINTS ?? "")
    .split(",")
    .map((f) => f.trim().toUpperCase())
    .filter((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f));
  const body =
    packageName && /^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(packageName) && fingerprints.length
      ? [
          {
            relation: ["delegate_permission/common.handle_all_urls"],
            target: { namespace: "android_app", package_name: packageName, sha256_cert_fingerprints: fingerprints },
          },
        ]
      : [];
  return Response.json(body, { headers: { "Cache-Control": "public, max-age=3600" } });
}
