import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { teamVersion } from "../../baba/team-version.mjs";

const ROOT = new URL("../../", import.meta.url).pathname;
const KIT = join(ROOT, "baba/toolkit");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

test("the toolkit skill is well formed (name, description, every script listed, size)", () => {
  const skill = readFileSync(join(KIT, "SKILL.md"), "utf8");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  assert.ok(front, "SKILL.md starts with --- frontmatter ---");
  assert.match(front[1], /^name: baba-toolkit$/m);
  const description = /^description: (.+)$/m.exec(front[1])?.[1] ?? "";
  assert.ok(description.length >= 1 && description.length <= 1024, `description is ${description.length} characters`);

  const named = new Set([...skill.matchAll(/scripts\/(\w+)\.py/g)].map((m) => m[1]));
  for (const name of named) assert.ok(existsSync(join(KIT, "scripts", `${name}.py`)), `SKILL.md names scripts/${name}.py, which doesn't exist`);
  const scripts = readdirSync(join(KIT, "scripts")).filter((f) => f.endsWith(".py") && f !== "_common.py");
  for (const file of scripts) assert.ok(named.has(file.replace(/\.py$/, "")), `scripts/${file} isn't listed in SKILL.md`);

  const bytes = walk(KIT)
    .filter((f) => !f.includes("__pycache__"))
    .reduce((sum, f) => sum + statSync(f).size, 0);
  assert.ok(bytes < 2 * 1024 * 1024, `the toolkit is ${bytes} bytes (limit 2 MB)`);
});

test("the team version covers the toolkit (but not Python's cache files)", () => {
  const copy = mkdtempSync(join(tmpdir(), "baba-copy-"));
  cpSync(join(ROOT, "baba"), copy, { recursive: true, filter: (src) => !src.includes("__pycache__") });
  const before = teamVersion(copy);
  mkdirSync(join(copy, "toolkit/scripts/__pycache__"), { recursive: true });
  writeFileSync(join(copy, "toolkit/scripts/__pycache__/x.pyc"), "cache");
  assert.equal(teamVersion(copy), before, "a __pycache__ file changed the team version");
  writeFileSync(join(copy, "toolkit/SKILL.md"), `${readFileSync(join(copy, "toolkit/SKILL.md"), "utf8")}\n`);
  assert.notEqual(teamVersion(copy), before, "changing the toolkit didn't change the team version");
});

const pythonReady =
  spawnSync("python3", ["-c", "import docx, openpyxl, pypdf, pypdfium2, formulas, PIL"], { stdio: "ignore" }).status === 0;

test("the toolkit selftest passes (builds faulty and clean files and checks every tool's report)", { skip: pythonReady ? false : "python3 with python-docx, openpyxl, pypdf, pypdfium2, formulas and Pillow isn't installed here" }, () => {
  const run = spawnSync("python3", [join(ROOT, "tests/toolkit/selftest.py")], { encoding: "utf8", timeout: 600_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`.slice(-4000));
});
