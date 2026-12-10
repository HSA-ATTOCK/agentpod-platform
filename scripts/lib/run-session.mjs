/**
 * Runs one turn of a Claude Managed Agents session and reports what the agent did: its text, the
 * bash commands it ran, the files it read, and what it cost. Used by `npm run baba:check-toolkit`
 * and the toolkit's live tests. The session always gets a spending cap and is always archived.
 */

/** Text of an agent.message event (its text blocks, in order). */
function messageText(event) {
  return (Array.isArray(event.content) ? event.content : [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text);
}

/** Text a tool printed (its text blocks, joined). */
function resultText(event) {
  return (Array.isArray(event.content) ? event.content : [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

/**
 * @param {any} client an Anthropic client (new Anthropic())
 * @param {{ agent: string, environmentId: string, message: string, budgetUsd: number, timeoutMs: number, title?: string }} opts
 * @returns {Promise<{ text: string, commands: string[], reads: string[], runs: { command: string, output: string }[], costUsd: number | null, sessionId: string, stopReason: string }>}
 */
export async function runSession(client, { agent, environmentId, message, budgetUsd, timeoutMs, title = "Baba toolkit check" }) {
  // Money is in minor units: "20" is $0.20
  const cents = Math.max(1, Math.round(budgetUsd * 100));
  const session = await client.beta.sessions.create({
    agent,
    environment_id: environmentId,
    title,
    budget: { type: "limit", max_list_cost: { amount: String(cents), currency: "USD" } },
  });
  const sessionId = session.id;
  const texts = [];
  const commands = [];
  const reads = [];
  const runs = [];
  const bashById = new Map();
  let stopReason = "timeout";
  let costUsd = null;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    try {
      // Open the stream before sending, so no event is missed
      const events = await client.beta.sessions.events.stream(sessionId, {}, { signal: abort.signal });
      await client.beta.sessions.events.send(sessionId, { events: [{ type: "user.message", content: [{ type: "text", text: message }] }] });
      const builtIn = new Set();
      const confirmed = new Set();
      stopReason = "stream_ended";
      for await (const event of events) {
        if (event.type === "agent.message") {
          texts.push(...messageText(event));
        } else if (event.type === "agent.tool_use") {
          builtIn.add(event.id);
          const input = event.input && typeof event.input === "object" ? event.input : {};
          if (event.name === "bash" && typeof input.command === "string") {
            commands.push(input.command);
            bashById.set(event.id, input.command);
          }
          if (event.name === "read" && typeof input.file_path === "string") reads.push(input.file_path);
        } else if (event.type === "agent.tool_result" && bashById.has(event.tool_use_id)) {
          runs.push({ command: bashById.get(event.tool_use_id), output: resultText(event) });
        } else if (event.type === "session.status_idle") {
          const reason = event.stop_reason?.type ?? "unknown";
          if (reason !== "requires_action") {
            stopReason = reason;
            break;
          }
          // A built-in tool waiting for permission: allow it (this is a test session in a sandbox)
          const waiting = (event.stop_reason.event_ids ?? []).filter((id) => !confirmed.has(id));
          const allow = waiting.filter((id) => builtIn.has(id));
          if (allow.length < waiting.length) {
            stopReason = "needs_input"; // a custom tool's answer, which only Baba's server can give
            break;
          }
          for (const id of allow) confirmed.add(id);
          if (allow.length) {
            await client.beta.sessions.events.send(sessionId, {
              events: allow.map((id) => ({ type: "user.tool_confirmation", tool_use_id: id, result: "allow" })),
            });
          }
        } else if (event.type === "session.status_terminated") {
          stopReason = "terminated";
          break;
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) throw error;
      stopReason = "timeout";
    }
    if (stopReason === "timeout") {
      await client.beta.sessions.events.send(sessionId, { events: [{ type: "user.interrupt" }] }).catch(() => {});
    }
    try {
      const amount = (await client.beta.sessions.retrieve(sessionId))?.usage?.list_cost?.amount;
      if (amount !== undefined && amount !== null) costUsd = Number(amount) / 100;
    } catch {
      // The cost is a nice-to-have: the cap above is what limits the spend
    }
  } finally {
    clearTimeout(timer);
    await Promise.resolve(client.beta.sessions.archive(sessionId)).catch(() => {});
  }
  return { text: texts.join("\n"), commands, reads, runs, costUsd, sessionId, stopReason };
}
