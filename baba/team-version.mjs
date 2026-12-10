/**
 * A short fingerprint of Baba's team as written in this folder (instructions, tools, QA scripts).
 * `npm run baba:setup` saves it on the agents on Claude, and the build saves it in
 * src/generated/team-version.json, so Admin → System health can tell when the agents on Claude
 * still have older instructions than the deployed app (fix: run npm run baba:setup).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function teamVersion(dir = fileURLToPath(new URL(".", import.meta.url))) {
  const hash = createHash("sha256");
  const files = [
    ...readdirSync(dir).filter((f) => f.endsWith(".mjs") && f !== "team-version.mjs"),
    ...readdirSync(`${dir}/qa-tools`).map((f) => `qa-tools/${f}`),
  ].sort();
  for (const file of files) {
    // Line endings don't change what the agents get told
    hash.update(`${file}\0${readFileSync(`${dir}/${file}`, "utf8").replace(/\r\n/g, "\n")}\0`);
  }
  return hash.digest("hex").slice(0, 16);
}
