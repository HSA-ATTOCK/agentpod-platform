import assert from "node:assert/strict";
import { test } from "node:test";
import { hideSecrets } from "../../src/lib/monitoring/hide-secrets";

test("hideSecrets blanks out the exact values it's given, wherever they appear", () => {
  const known = ["Wq9!xLm2#pRt", "shop-db-pass-77", "production", "true", "42", "  "];
  const text = [
    "Connecting with Wq9!xLm2#pRt to the database",
    "url=postgres://app@db.internal/shop?pw=shop-db-pass-77&ssl=1",
    "Creating an optimized production build",
  ].join("\n");
  const out = hideSecrets(text, known);
  assert.doesNotMatch(out, /Wq9!xLm2#pRt/);
  assert.doesNotMatch(out, /shop-db-pass-77/);
  // Ordinary words and tiny values are left alone, or the log would be unreadable
  assert.match(out, /Creating an optimized production build/);
  assert.equal(out.split("\n").length, 3);
});

test("hideSecrets hides things shaped like keys even when it wasn't told about them", () => {
  const samples: [string, RegExp][] = [
    ["aws key AKIAIOSFODNN7EXAMPLE used", /AKIAIOSFODNN7EXAMPLE/],
    ["token ghp_abcdefghijklmnopqrstuvwxyz0123456789 ok", /ghp_abcdefghij/],
    ["github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz", /github_pat_11ABCDEFG/],
    ["slack xoxb-1234567890-abcdefghijkl", /xoxb-1234567890/],
    ["maps AIzaSyA1234567890abcdefghijklmnopqrstu", /AIzaSyA1234567890/],
    ["openai sk-proj-abcdefghijklmnopqrstuvwx", /sk-proj-abcdefghij/],
    ["supabase sb_secret_abcdefghijklmnopqrstuv", /sb_secret_abcdefghij/],
    ["stripe sk_live_abcdefghijklmnop", /sk_live_abcdefghij/],
    ["DATABASE_URL=postgres://admin:hunter2hunter2@db.example.com:5432/app", /hunter2hunter2/],
    ["STRIPE_SECRET_KEY=whatever-it-is-123", /whatever-it-is-123/],
    ['export SMTP_PASSWORD="my mail pass"', /my mail pass/],
    ["MY_API_TOKEN: abc123def456", /abc123def456/],
  ];
  for (const [line, leaked] of samples) assert.doesNotMatch(hideSecrets(line), leaked, line);
});

test("hideSecrets hides a whole private key block", () => {
  const pem = ["before", "-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "abcdEFGH1234", "-----END PRIVATE KEY-----", "after"].join("\n");
  const out = hideSecrets(pem);
  assert.doesNotMatch(out, /MIIEvQIBADANBgkqhkiG9w0BAQEFAASC|abcdEFGH1234/);
  assert.match(out, /^before\n/);
  assert.match(out, /\nafter$/);
});

test("hideSecrets leaves ordinary build output alone", () => {
  const log = [
    'Running "npm run build"',
    "Type error: Property 'x' does not exist on type 'Props'.",
    "  ▲ Next.js 16.0.0",
    "Compiled successfully in 12.3s",
    "Route (app)                Size  First Load JS",
    "NEXT_PUBLIC_SITE_URL=https://example.com",
    "Fetching https://example.com/api/products",
    "Error: Command \"npm run build\" exited with 1",
  ].join("\n");
  assert.equal(hideSecrets(log), log);
});
