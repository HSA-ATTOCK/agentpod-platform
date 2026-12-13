/**
 * After a deploy: what still has to be done by hand, and when to tell the platform admins.
 * Pure (no database or network), so it's unit-tested; deploy-check.ts gathers the state and sends.
 */

export type DeployState = {
  /** The running commit (null for a local build) */
  version: string | null;
  /** Database updates whose tables are missing, in the order to run them */
  missingUpdates: { file: string; missingTables: string[] }[];
  /** The agents' instructions on Claude compared with this version of the app */
  instructions: "current" | "older" | "unknown" | "not-set-up" | "unreadable";
};

/** The last notice sent (from the audit log) */
export type LastNotice = { kind: "reminder" | "ready"; key: string; at: number };

export type DeployNotice = { kind: "reminder" | "ready"; key: string; title: string; message: string };

const DAY = 24 * 3_600_000;

const needsSetup = (state: DeployState) => state.instructions === "older" || state.instructions === "unknown" || state.instructions === "not-set-up";

function steps(state: DeployState) {
  const out: string[] = [];
  if (state.missingUpdates.length) {
    out.push(
      `Run ${state.missingUpdates.length === 1 ? "this database update" : "these database updates"} in Supabase → SQL Editor, in this order: ${state.missingUpdates
        .map((u) => u.file)
        .join(", ")}. Each file is in supabase/migrations/ and is safe to run again. Until then the features that use ${
        state.missingUpdates.length === 1 ? "it" : "them"
      } are paused.`,
    );
  }
  if (needsSetup(state)) {
    out.push(
      state.instructions === "older"
        ? "The agents on Claude still have the previous instructions and tools. In the Codespace, run: npm run baba:setup"
        : "Baba can't tell which instructions the agents on Claude have. In the Codespace, run: npm run baba:setup",
    );
  }
  return out;
}

const label = (version: string | null) => (version ? `Version ${version.slice(0, 7)}` : "This version");

/**
 * What to send now, if anything: a reminder when something is missing (again after a day if it still
 * is, and straight away when a new deploy or a change makes it different), or one "all set" note
 * once everything is done after a reminder.
 */
export function nextDeployNotice(state: DeployState, last: LastNotice | null, now: number): DeployNotice | null {
  const todo = steps(state);
  if (!todo.length) {
    if (last?.kind !== "reminder") return null;
    return {
      kind: "ready",
      key: `${state.version ?? "local"}|ready`,
      title: "Deploy all set",
      message: `${label(state.version)} has everything it needs: the database updates are in and the agents have the new instructions.`,
    };
  }
  const key = [state.version ?? "local", state.missingUpdates.map((u) => u.file).join(","), needsSetup(state) ? state.instructions : ""].join("|");
  if (last && last.kind === "reminder" && last.key === key && now - last.at < DAY) return null;
  return {
    kind: "reminder",
    key,
    title: `After the deploy: ${todo.length} step${todo.length === 1 ? "" : "s"} left`,
    message: `${label(state.version)} is running, but ${todo.length === 1 ? "one thing still needs" : "two things still need"} doing by hand:\n${todo
      .map((step, i) => `${i + 1}. ${step}`)
      .join("\n")}\nAdmin → System health turns green when it's done. You'll get this reminder once a day until then.`,
  };
}
