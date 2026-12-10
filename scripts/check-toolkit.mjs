/**
 * npm run baba:check-toolkit: one short session (a few cents, capped at $0.20) proves the agents
 * can use the baba-toolkit skill. The Writer runs check_contrast on #767676 over white, whose
 * contrast ratio is 4.54:1; the check passes only if it ran the tool and reported that ratio.
 *
 * Needs ANTHROPIC_API_KEY (in .env.local) and baba.lock.json from npm run baba:setup.
 */
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runSession } from "./lib/run-session.mjs";

export const MESSAGE =
  'Use the baba-toolkit skill: run check_contrast.py "#767676 on #ffffff" and reply with only its RESULT line and the ratio.';
const NEXT_STEP = "Run npm run baba:setup, then try again; if it still fails, send this output.";
const LOCK_FILE = "baba.lock.json";

/** True when the reply holds the known ratio, 4.54 (not 4.5, not 14.54). */
export function judge(text) {
  return /(?<![\d.])4\.54(?![\d])/.test(text ?? "");
}

function fail(why) {
  console.log(`FAIL: ${why} ${NEXT_STEP}`);
  process.exitCode = 1;
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) return fail("ANTHROPIC_API_KEY isn't set (add it to .env.local).");
  if (!existsSync(LOCK_FILE)) return fail(`${LOCK_FILE} isn't here, so the agents haven't been set up yet.`);
  const lock = JSON.parse(readFileSync(LOCK_FILE, "utf8"));
  const writer = lock.agents?.writer?.id;
  if (!writer || !lock.environmentId) return fail(`${LOCK_FILE} has no Writer or environment.`);
  if (!lock.toolkit?.id) return fail("the toolkit skill hasn't been uploaded yet.");

  console.log("Asking the Writer to run one toolkit check (one short session, capped at $0.20)…");
  const out = await runSession(new Anthropic(), {
    agent: writer,
    environmentId: lock.environmentId,
    message: MESSAGE,
    budgetUsd: 0.2,
    timeoutMs: 180_000,
    title: "Baba toolkit check",
  });
  const cost = out.costUsd === null ? "cost unknown" : `cost $${out.costUsd.toFixed(2)}`;
  const ran = out.commands.some((command) => command.includes("check_contrast"));
  if (ran && judge(out.text)) {
    console.log(`PASS: the Writer ran the toolkit's check_contrast and reported 4.54:1 (${cost}).`);
    return;
  }
  const reply = out.text.replace(/\s+/g, " ").trim().slice(0, 300) || "(no reply)";
  const why = !ran
    ? "the Writer didn't run check_contrast (is the baba-toolkit skill attached to it?)."
    : "the Writer ran check_contrast but didn't report 4.54:1.";
  fail(`${why} It stopped with "${out.stopReason}" after ${out.commands.length} command(s), ${cost}. Its reply: ${reply}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => fail(`${error instanceof Error ? error.message : String(error)}.`));
}
