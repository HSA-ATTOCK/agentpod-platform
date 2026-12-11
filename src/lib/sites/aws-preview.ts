import "server-only";
import { CloudFrontClient, CreateInvalidationCommand, waitUntilInvalidationCompleted } from "@aws-sdk/client-cloudfront";
import { DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { serverOrigin } from "@/lib/origin";
import { fillPlaceholders, hasPlaceholders, previewHtml } from "./placeholders";

/**
 * Website previews on AWS: each version is copied to s3://<sites bucket>/p/<slug>/ and served by the
 * sites CloudFront distribution at <SITES_PREVIEW_URL>/p/<slug> (see infrastructure/terraform/sites.tf).
 * The link stays the same for every version, so a change in the chat updates the same website.
 * CloudFront adds the preview's security headers (sandbox, no indexing); an S3 lifecycle rule removes
 * previews 30 days after their last update, like the preview's expiry date.
 * Needs: AWS_REGION, SITES_S3_BUCKET, SITES_CLOUDFRONT_DISTRIBUTION_ID and SITES_PREVIEW_URL.
 * Without them, previews are served by Baba itself at /preview/<slug> (src/lib/sites/serve.ts).
 */

export function isAwsPreviewConfigured() {
  return Boolean(process.env.AWS_REGION && process.env.SITES_S3_BUCKET && process.env.SITES_CLOUDFRONT_DISTRIBUTION_ID && process.env.SITES_PREVIEW_URL);
}

export const awsPreviewUrl = (slug: string) => `${process.env.SITES_PREVIEW_URL!.replace(/\/+$/, "")}/p/${slug}`;

const prefix = (slug: string) => `p/${slug}/`;
const s3 = () => new S3Client({ region: process.env.AWS_REGION });

/** Hashed build files never change; everything else is re-checked after a minute so updates show quickly. */
const cacheControl = (path: string) => (/^_(next|expo)\/static\//.test(path) ? "public, max-age=31536000, immutable" : "public, max-age=60");

export type PreviewFile = { path: string; bytes: Uint8Array; type: string };

/** Hashed build files (their names change with their content) */
const BUILD_FILE = /^p\/[^/]+\/_(?:next|expo)\/static\//;

/**
 * The old version's files to remove: its pages and data go, but its hashed build files stay. A
 * visitor who still has the old page open (or a CloudFront copy of it from a few seconds ago) then
 * keeps working instead of crashing on a missing script. The S3 lifecycle rule removes them later.
 */
export function staleKeys(existing: string[], keep: Set<string>, slug: string) {
  return existing.filter((key) => key.startsWith(prefix(slug)) && !keep.has(key) && !BUILD_FILE.test(key));
}

/**
 * Copies one version of a site to its preview folder, removes files the new version no longer has, and
 * refreshes CloudFront. Returns the refresh's id (waitForPreviewRefresh waits until visitors get the new version).
 */
export async function uploadAwsPreview(slug: string, files: PreviewFile[]) {
  const client = s3();
  const bucket = process.env.SITES_S3_BUCKET!;
  const opts = { basePath: `/p/${slug}`, formEndpoint: `${serverOrigin()}/api/forms/${slug}`, siteUrl: awsPreviewUrl(slug) };
  const decoder = new TextDecoder();
  const queue = [...files];
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const text = hasPlaceholders(file.path) ? decoder.decode(file.bytes) : null;
      const body = text === null ? file.bytes : /\.html?$/i.test(file.path) ? previewHtml(text, opts) : fillPlaceholders(text, opts);
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: `${prefix(slug)}${file.path}`, Body: body, ContentType: file.type, CacheControl: cacheControl(file.path) }),
      );
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const keep = new Set(files.map((f) => `${prefix(slug)}${f.path}`));
  await deleteKeys(client, bucket, staleKeys(await listKeys(client, bucket, slug), keep, slug));
  return refresh(slug);
}

/** Waits (at most maxSeconds) until CloudFront serves the new version everywhere. */
export async function waitForPreviewRefresh(invalidationId: string | undefined, maxSeconds = 90) {
  if (!invalidationId) return;
  const client = new CloudFrontClient({ region: process.env.AWS_REGION });
  await waitUntilInvalidationCompleted(
    { client, maxWaitTime: maxSeconds, minDelay: 3, maxDelay: 10 },
    { DistributionId: process.env.SITES_CLOUDFRONT_DISTRIBUTION_ID, Id: invalidationId },
  );
}

/** Takes a preview offline (switched off or deleted). */
export async function removeAwsPreview(slug: string) {
  const client = s3();
  const bucket = process.env.SITES_S3_BUCKET!;
  await deleteKeys(client, bucket, await listKeys(client, bucket, slug));
  await refresh(slug);
}

async function listKeys(client: S3Client, bucket: string, slug: string) {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix(slug), ContinuationToken: token }));
    for (const o of page.Contents ?? []) if (o.Key) keys.push(o.Key);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

async function deleteKeys(client: S3Client, bucket: string, keys: string[]) {
  for (let i = 0; i < keys.length; i += 1000) {
    await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
  }
}

async function refresh(slug: string) {
  const result = await new CloudFrontClient({ region: process.env.AWS_REGION }).send(
    new CreateInvalidationCommand({
      DistributionId: process.env.SITES_CLOUDFRONT_DISTRIBUTION_ID,
      InvalidationBatch: { CallerReference: `preview-${slug}-${Date.now()}`, Paths: { Quantity: 1, Items: [`/p/${slug}*`] } },
    }),
  );
  return result.Invalidation?.Id;
}
