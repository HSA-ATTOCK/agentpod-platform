/**
 * The Baba toolkit as a Claude skill: `npm run baba:setup` uploads baba/toolkit/ through the Skills
 * API (a new version only when the files changed) and pins that version on every specialist.
 * The skill id, pinned version and a fingerprint of the files are kept in baba.lock.json.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GENERATED } from "../baba/team-version.mjs";

const DEFAULT_DIR = fileURLToPath(new URL("../baba/toolkit", import.meta.url));

/** Every toolkit file as { name: "<skillName>/<path>", data }, sorted, without generated files. */
export function toolkitFiles(dir = DEFAULT_DIR, skillName = "baba-toolkit") {
  const walk = (rel) =>
    readdirSync(rel ? `${dir}/${rel}` : dir).flatMap((name) => {
      const path = rel ? `${rel}/${name}` : name;
      if (GENERATED.test(path)) return [];
      return statSync(`${dir}/${path}`).isDirectory() ? walk(path) : [path];
    });
  return walk("")
    .sort()
    .map((path) => {
      let data = readFileSync(`${dir}/${path}`);
      // A test copy is uploaded under its own name (the skill's name can never change once created)
      if (path === "SKILL.md" && skillName !== "baba-toolkit") {
        data = Buffer.from(data.toString("utf8").replace(/^name: baba-toolkit$/m, `name: ${skillName}`));
      }
      return { name: `${skillName}/${path}`, data };
    });
}

/** A short fingerprint of the files (names and contents). */
export function toolkitHash(files) {
  const hash = createHash("sha256");
  for (const f of files) hash.update(`${f.name}\0`).update(f.data).update("\0");
  return hash.digest("hex").slice(0, 16);
}

/**
 * Makes sure Claude has the current toolkit and returns { id, version, hash } for the agents.
 * lock.toolkit is updated and saved straight after each upload, so a run that stops halfway
 * never creates a second skill.
 */
export async function syncToolkit(client, lock, { dir = DEFAULT_DIR, skillName = "baba-toolkit", displayName = "Baba toolkit", save = () => {}, log = console.log } = {}) {
  const files = toolkitFiles(dir, skillName);
  const hash = toolkitHash(files);
  const current = lock.toolkit ?? {};
  if (current.id && current.version && current.hash === hash) {
    log(`${displayName} unchanged: ${current.id} (version ${current.version})`);
    return { id: current.id, version: current.version, hash };
  }
  // The SDK sends a File's name as given, so the folder structure survives the upload
  const upload = files.map((f) => new File([f.data], f.name));
  try {
    if (current.id) {
      const version = await client.skills.versions.create(current.id, { files: upload });
      lock.toolkit = { id: current.id, version: version.id, hash };
    } else {
      const skill = await client.skills.create({ display_name: displayName, files: upload });
      lock.toolkit = { id: skill.id, version: skill.latest_version_id, hash };
    }
  } catch (error) {
    throw new Error(`Couldn't upload the Baba toolkit: ${error instanceof Error ? error.message : String(error)}`);
  }
  save();
  log(`Uploaded ${displayName}: ${lock.toolkit.id} (version ${lock.toolkit.version})`);
  return { ...lock.toolkit };
}
