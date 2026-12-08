import type { TaskStep } from "@/types/chat";

/** A row in a steps list: one step, or several identical ones in a row ("Running code ×14"). */
export type StepRow = { key: string; step: TaskStep; count: number; details: string[] };

/** Groups steps in a row that read the same (same label, status and specialist). */
export function groupSteps(steps: TaskStep[]): StepRow[] {
  const rows: StepRow[] = [];
  for (const step of steps) {
    const last = rows.at(-1);
    if (last && last.step.label === step.label && last.step.status === step.status && last.step.agent === step.agent) {
      last.count++;
      if (step.detail) last.details.push(step.detail);
    } else {
      rows.push({ key: step.id, step, count: 1, details: step.detail ? [step.detail] : [] });
    }
  }
  return rows;
}

/** The newest version of each file name (an agent saving the same name again makes a newer version). */
export function latestByName<F extends { name: string }>(files: F[]): F[] {
  const seen = new Set<string>();
  const out: F[] = [];
  for (const file of [...files].reverse()) {
    if (seen.has(file.name)) continue;
    seen.add(file.name);
    out.push(file);
  }
  return out.reverse();
}
