// Saves the team's fingerprint (baba/team-version.mjs) for the app: runs before every build.
import { writeFileSync } from "node:fs";
import { teamVersion } from "../baba/team-version.mjs";

const version = teamVersion();
writeFileSync(new URL("../src/generated/team-version.json", import.meta.url), `${JSON.stringify({ version }, null, 2)}\n`);
console.log(`Team version ${version}`);
