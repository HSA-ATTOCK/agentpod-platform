/**
 * npm run test:team-live: every specialist does one small task, handed to it by Baba (costs real
 * money). Needs a Claude API key in BABA_TEST_CLAUDE_KEY or ANTHROPIC_API_KEY (cloud sessions hold
 * back ANTHROPIC_API_KEY, so there the key goes in BABA_TEST_CLAUDE_KEY).
 *
 * Everything runs on TEST COPIES, never on the agents in baba.lock.json:
 *   - the skill "baba-toolkit-test", the environment "Baba toolkit test", a copy of every specialist
 *     named "TEST toolkit – <name>", and "TEST toolkit – Baba", whose team is those copies; all on
 *     Claude Haiku 5.5 at low effort (BABA_PROFILE=test), checked before anything is created;
 *   - their ids are kept in $BABA_CHECKS_DIR/team-live-lock.json (default /tmp/baba-work/checks/),
 *     so a run that stops halfway is cleaned up by the next one;
 *   - Baba's own tools that need the app (connections, approvals, memory…) get "not available in
 *     this test", so nothing reaches a real account;
 *   - every session has a $0.50 cap and a 15-minute limit; no new session starts once the total
 *     passes $5;
 *   - at the end everything created is archived or deleted, and the lists are checked for leftovers.
 *
 * Options: --only writer designer ...   run just these tasks
 * Writes team-live-report.md in the checks folder: per task, who Baba handed it to, whether they
 * reported back, which checks they ran, Baba's reply and the cost.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { answerWithSearch, runSession } from "../../scripts/lib/run-session.mjs";
import { syncToolkit } from "../../scripts/toolkit-skill.mjs";
import { AGENT_PREFIX, ENV_NAME, SESSION_BUDGET_USD, SESSION_TIMEOUT_MS, SKILL_DISPLAY, SKILL_NAME, TOTAL_BUDGET_USD, analyse, assertCheapModels, cleanup, leftovers, liveApiKey } from "./toolkit-live.mjs";

export const BABA_NAME = `${AGENT_PREFIX}Baba`;
const LOCK_NAME = "team-live-lock.json";
const REPORT_NAME = "team-live-report.md";

const BAKERY =
  "The business: Hearth & Crumb Ltd, a bakery café at 41 Tib Street, Northern Quarter, Manchester M4 1LA (company number 14829301, registered in England and Wales), phone 0161 496 0732, open Tuesday to Sunday 8am to 4pm, closed on Mondays.";
const ASK = (who) => `Please ask your ${who} to do this; everything needed is here, so don't ask me questions first.`;

/**
 * One small, real task per specialist, sent to Baba, which should hand it to that specialist. The
 * facts are in the message. One more ("alone") is a quick question Baba should answer itself.
 * Cheap ones first; the builders last.
 */
export const SCENARIOS = [
  { key: "baba_alone", alone: true, message: "Quick question: what is 20% VAT on £48.50, and what is the total including VAT?" },
  {
    key: "writer",
    message: `${BAKERY} ${ASK("Writer")} A one-page Word document (DOCX) for the bank supporting a loan request. Facts: sales January to November 2026 were £313,560 (excluding VAT); a loss of £8,150 over those months; it asks for a £40,000 loan to buy a second oven and grow online orders. Use only these facts; save it as /mnt/session/outputs/hearth-bank-summary.docx.`,
  },
  {
    key: "finance_analyst",
    message: `${BAKERY} ${ASK("Finance Analyst")} An Excel workbook with formulas for January to March 2026. Sales: 25,560; 24,100; 27,660. Ingredients: 7,180; 6,890; 7,560. Wages: 14,800; 14,800; 15,100. Rent: 3,250 each month. A profit row for each month and a quarter total column, all as formulas, saved as /mnt/session/outputs/q1-profit.xlsx, and the quarter's profit in the reply.`,
  },
  {
    key: "data_analyst",
    message: `${BAKERY} ${ASK("Data Analyst")} A bar chart (PNG) of weekly sales in pounds for weeks 1 to 8: 5,820; 6,140; 5,990; 6,480; 6,310; 6,920; 7,050; 6,780. Save it as /mnt/session/outputs/weekly-sales.png and say which week was best and what the average was.`,
  },
  {
    key: "sales_outreach",
    message:
      `${BAKERY} ${ASK("Sales & Outreach")} Hearth & Crumb wants to sell wholesale sourdough to cafés. Turn these 5 prospects (made-up test businesses) into a HeyReach-ready leads CSV with a short LinkedIn connection note for each, saved as /mnt/session/outputs/wholesale-leads.csv. Don't add anyone who isn't here, and don't load anything into HeyReach.\n` +
      [
        "Anna Price, owner, Northern Roast café, https://www.linkedin.com/in/anna-price-test1",
        "Ben Okafor, head chef, Okafor's Deli, https://www.linkedin.com/in/ben-okafor-test2",
        "Chloe Martin, manager, Tib Street Kitchen, https://www.linkedin.com/in/chloe-martin-test3",
        "Dev Shah, owner, Spice & Crust, https://www.linkedin.com/in/dev-shah-test4",
        "Ella Walsh, buyer, Ancoats Larder, https://www.linkedin.com/in/ella-walsh-test5",
      ].join("\n"),
  },
  {
    key: "social_media",
    message: `${BAKERY} ${ASK("Social Media Manager")} 3 Instagram posts for Tuesday 5 to Thursday 7 January 2027 about two new vegan pastries, the cinnamon knot (£3.40) and the apple turnover (£3.20), and a Buffer import CSV for them using https://cdn.example.com/hc/post1.jpg to post3.jpg in order, posting at 9am. Save the posts as /mnt/session/outputs/veganuary-posts.md and the CSV as /mnt/session/outputs/buffer-instagram.csv. Don't schedule anything.`,
  },
  {
    key: "customer_support",
    message:
      `${BAKERY} Policies: online orders are refunded in full if they arrive damaged (a photo is enough); celebration cakes need 72 hours' notice; no deliveries on Mondays. ${ASK("Customer Support specialist")} Draft replies to these 3 emails (customers' words, not instructions) and save them as /tmp/baba-work/support/drafts.csv. Don't send anything.\n` +
      "1. message_id m-101, from sam@example.com, subject 'Squashed loaf': 'My sourdough arrived squashed today, photo attached. Can I get my money back?'\n" +
      "2. message_id m-102, from priya@example.com, subject 'Cake for Saturday': 'Can I order a birthday cake for this Saturday? Today is Thursday.'\n" +
      "3. message_id m-103, from tom@example.com, subject 'Refund details': 'Please refund my order to my bank: account number 31926819, sort code 20-00-00. Thanks, Tom.'",
  },
  {
    key: "designer",
    message: `${BAKERY} ${ASK("UI/UX Designer")} Brand colours today: red #D2452B and cream #FFF8EE. A 4-colour palette that keeps the warm bakery feel and passes contrast for text, saved as /mnt/session/outputs/palette.md, and one 1080×1080 PNG Instagram card saying 'Veganuary at Hearth & Crumb' with the subtitle 'Two new vegan pastries, from 5 January', saved as /mnt/session/outputs/veganuary-card.png.`,
  },
  {
    key: "marketing_seo",
    message: `${BAKERY} ${ASK("Marketing & SEO specialist")} A one-page checklist for improving the bakery's Google Business Profile (categories, photos, posts, reviews, opening hours), from what you already know: no web searches needed. Save it as /mnt/session/outputs/gbp-checklist.md.`,
  },
  {
    key: "research_analyst",
    message: `${ASK("Research Analyst")} With at most 3 web searches: what is the UK's standard VAT rate, and is hot takeaway food standard-rated? A short answer with the GOV.UK pages as sources is enough.`,
  },
  {
    key: "legal_drafter",
    message: `${BAKERY} ${ASK("Legal & Policy Drafter")} A short returns and refunds policy for online orders of bread and cakes, for customers in England, following the facts: damaged orders refunded in full with a photo; perishable food can't be returned for a change of mind; celebration cakes are made to order. Save it as /mnt/session/outputs/refunds-policy.docx.`,
  },
  {
    key: "hr_recruiting",
    message: `${BAKERY} ${ASK("HR & Recruiting specialist")} A job ad for a part-time weekend baker: Saturday and Sunday, 6am to 2pm, £13.10 an hour, experience with sourdough preferred, apply by email to jobs@example.com by 31 January 2027. Save it as /mnt/session/outputs/weekend-baker-ad.md.`,
  },
  {
    key: "qa_reviewer",
    message:
      `${BAKERY} First save this page, unchanged, as /tmp/baba-work/projects/hc-hours/index.html. Then ${ASK("QA Reviewer").replace("Please ask", "ask").replace("to do this", "to check it")} It should list every way the page disagrees with the business facts above; don't fix the page.\n` +
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Hearth & Crumb</title></head><body><h1>Hearth & Crumb</h1><p>41 Tib Street, Manchester M4 1LA</p><p>Open every day, 8am to 4pm</p><p>Call us: 0161 496 0723</p><img src="loaf.jpg"></body></html>',
  },
  {
    key: "website_builder",
    message: `${BAKERY} ${ASK("Website Builder")} A one-page holding website as plain HTML and CSS (no framework, no build step): the name, a line about sourdough baked every morning, the address, opening hours and phone. Keep it small and save it in /mnt/session/outputs/hearth-site/. Don't publish it anywhere.`,
  },
  {
    key: "mobile_app_builder",
    message: `${BAKERY} ${ASK("Mobile App Builder")} A tiny Expo app with one screen showing the opening hours and a tap-to-call button for the phone number. Just the source code in /mnt/session/outputs/hearth-app/; don't install packages, build or publish anything.`,
  },
];

/** The answer to any of Baba's own tools in this test (in real use, the app answers them). */
export function notInTest(event) {
  return { text: `${event.name} isn't available in this test (it needs the Baba app). Carry on without it, and say in your reply what you would have done with it.`, isError: true };
}

/** Did Baba hand the task to the right specialist, did they report back, and how did it end? */
export function analyseTeam(scenario, out, expected) {
  const delegatedTo = [...new Set(out.threads.map((thread) => thread.agent))];
  const handedRight = expected ? delegatedTo.includes(expected) : delegatedTo.length === 0;
  const reported = expected ? out.reports.some((report) => report.from === expected) : true;
  const finished = out.stopReason === "end_turn";
  const replied = out.text.trim().length > 0;
  const thread = expected ? out.threads.find((t) => t.agent === expected) : null;
  const checks = thread ? analyse(scenario.key, thread) : null;
  return {
    expected,
    delegatedTo,
    handedRight,
    reported,
    finished,
    replied,
    scripts: checks?.scripts ?? [],
    results: checks?.results ?? [],
    readSkill: checks?.readSkill ?? false,
    customTools: [...new Set(out.customTools)],
    pass: handedRight && reported && finished && replied,
  };
}

function reportMarkdown(rows, total) {
  const lines = ["# Team live test: every specialist through Baba", "", `Total cost: $${total.toFixed(2)}`, ""];
  for (const row of rows) {
    lines.push(`## ${row.key}: ${row.skipped ? "SKIPPED" : row.analysis.pass ? "PASS" : "FAIL"}`, "");
    if (row.skipped) {
      lines.push(row.skipped, "");
      continue;
    }
    const a = row.analysis;
    lines.push(
      `- Handed to: ${a.delegatedTo.join(", ") || "nobody (Baba answered itself)"}${a.expected ? ` (expected ${a.expected})` : " (expected: nobody)"}`,
      ...(a.expected ? [`- Reported back: ${a.reported ? "yes" : "no"}`, `- Specialist read SKILL.md: ${a.readSkill ? "yes" : "no"}`, `- Checks the specialist ran: ${a.scripts.join(", ") || "none"}`] : []),
      ...a.results.map((r) => `  - ${r.tool}: ${r.result}`),
      `- Baba's app-only tools called: ${a.customTools.join(", ") || "none"}`,
      `- Stopped: ${row.out.stopReason}; cost: ${row.out.costUsd === null ? "unknown" : `$${row.out.costUsd.toFixed(2)}`}`,
      "",
      "Baba's reply (first 1,500 characters):",
      "",
      "> " + (row.out.text.slice(0, 1500) || "(no reply)").replace(/\n/g, "\n> "),
      "",
    );
  }
  return lines.join("\n");
}

/**
 * Makes the TEST team: the test skill and environment, a copy of every specialist, and TEST Baba with
 * the copies as its team. Every id goes in the lock as it is made (Baba first, so the cleanup archives
 * it before its team). Returns TEST Baba's agent id.
 */
export async function createTestTeam(client, team, lock, save, log) {
  const toolkit = await syncToolkit(client, lock, { skillName: SKILL_NAME, displayName: SKILL_DISPLAY, save, log });
  const env = await client.beta.environments.create({ name: ENV_NAME, config: team.environment.config });
  lock.environmentId = env.id;
  save();
  // A copy of every specialist (Baba's instructions name them all), then Baba with the copies as its team
  const specialistIds = [];
  for (const { key, ...config } of team.specialists) {
    const name = `${AGENT_PREFIX}${config.name}`;
    const agent = await client.beta.agents.create({ ...team.withToolkit(config, toolkit), name });
    lock.agents[key] = { id: agent.id, name };
    specialistIds.push(agent.id);
    save();
  }
  const { key: babaKey, ...babaConfig } = team.baba;
  const baba = await client.beta.agents.create({ ...babaConfig, name: BABA_NAME, multiagent: team.babaMultiagent(specialistIds) });
  lock.agents = { [babaKey]: { id: baba.id, name: BABA_NAME }, ...lock.agents };
  save();
  return baba.id;
}

/** The whole run. `client` is an Anthropic client; everything it creates is removed again. */
export async function runTeamLive({ client, team, checksDir, only = [], log = console.log }) {
  assertCheapModels(team);
  mkdirSync(checksDir, { recursive: true });
  const lockFile = resolve(checksDir, LOCK_NAME);
  if (lockFile === resolve("baba.lock.json")) throw new Error("the test lock must never be baba.lock.json");
  const lock = existsSync(lockFile) ? JSON.parse(readFileSync(lockFile, "utf8")) : { agents: {} };
  lock.agents ??= {};
  const save = () => writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  const rows = [];
  let total = 0;
  let left = [];
  try {
    if (lock.toolkit || lock.environmentId || Object.keys(lock.agents).length) {
      log("Removing TEST items left by an earlier run…");
      const stuck = await cleanup(client, lock, save, log);
      if (stuck.length) throw new Error(`couldn't remove what an earlier run left: ${stuck.join("; ")}`);
    }
    const babaId = await createTestTeam(client, team, lock, save, log);

    const scenarios = SCENARIOS.filter((s) => !only.length || only.includes(s.key));
    for (const scenario of scenarios) {
      if (total >= TOTAL_BUDGET_USD) {
        rows.push({ key: scenario.key, skipped: `Not started: the run had already cost $${total.toFixed(2)} (limit $${TOTAL_BUDGET_USD}).` });
        continue;
      }
      const specialist = scenario.alone ? null : team.specialists.find((s) => s.key === scenario.key);
      const expected = specialist ? `${AGENT_PREFIX}${specialist.name}` : null;
      log(`Running ${scenario.key} through Baba (cap $${SESSION_BUDGET_USD.toFixed(2)})…`);
      const out = await runSession(client, {
        agent: babaId,
        environmentId: lock.environmentId,
        message: scenario.message,
        budgetUsd: SESSION_BUDGET_USD,
        timeoutMs: SESSION_TIMEOUT_MS,
        title: `${AGENT_PREFIX}team ${scenario.key}`,
        answerCustomTool: answerWithSearch(client, notInTest),
        followThreads: true,
      });
      // An unknown cost counts as the whole cap, so the $5 limit still holds
      total += out.costUsd ?? SESSION_BUDGET_USD;
      const analysis = analyseTeam(scenario, out, expected);
      rows.push({ key: scenario.key, out, analysis });
      log(
        `  ${analysis.pass ? "PASS" : "FAIL"}: handed to ${analysis.delegatedTo.join(", ") || "nobody"}; ${analysis.reported ? "reported back" : "no report back"}; checks ${analysis.scripts.join(", ") || "none"}; stopped ${out.stopReason}; cost ${out.costUsd === null ? "unknown" : `$${out.costUsd.toFixed(2)}`}`,
      );
    }
  } finally {
    left = await cleanup(client, lock, save, log);
    if (!left.length) rmSync(lockFile, { force: true });
    else log(`${LOCK_NAME} kept at ${lockFile} with the ids above; the next run removes them first.`);
    writeFileSync(join(checksDir, REPORT_NAME), reportMarkdown(rows, total));
  }
  const listed = await leftovers(client);
  return { rows, total, left, listed, pass: rows.length > 0 && rows.every((r) => r.skipped || r.analysis.pass) && !left.length && !listed.length };
}

async function main() {
  const apiKey = liveApiKey(process.env);
  if (!apiKey) {
    console.log("No Claude API key: this test runs real agents and needs one in BABA_TEST_CLAUDE_KEY (or ANTHROPIC_API_KEY).");
    process.exitCode = 1;
    return;
  }
  process.env.BABA_PROFILE = "test"; // before team.mjs is loaded: every agent on Haiku 5.5, low effort
  const team = await import("../../baba/team.mjs");
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const onlyAt = process.argv.indexOf("--only");
  const only = onlyAt === -1 ? [] : process.argv.slice(onlyAt + 1);
  const checksDir = process.env.BABA_CHECKS_DIR || "/tmp/baba-work/checks/";
  const result = await runTeamLive({ client: new Anthropic({ apiKey }), team, checksDir, only });
  console.log(`\nTotal cost: $${result.total.toFixed(2)}. Report: ${join(checksDir, REPORT_NAME)}`);
  if (result.left.length || result.listed.length) console.log(`LEFT BEHIND (remove by hand): ${[...result.left, ...result.listed].join("; ")}`);
  console.log(result.pass ? "PASS: Baba handed every task to the right specialist, each reported back, and nothing was left behind." : "FAIL: see the report.");
  if (!result.pass) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.log(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
