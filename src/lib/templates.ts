/**
 * Workspace task templates: a request saved from a chat so anyone in the workspace can start it again
 * in one click (Ask Baba → a new chat → "Your team's templates"). Used on the browser and the server.
 */

export const TEMPLATE_TITLE_MAX = 80;
export const TEMPLATE_PROMPT_MAX = 4000;
const SUGGEST_MAX = 60;

export type TaskTemplate = { id: string; title: string; prompt: string; createdBy: string | null; createdByName: string | null; createdAt: string; mine: boolean };

/** A name for the template: the request's first line, cut at a word. */
export function suggestTemplateTitle(prompt: string) {
  const line = prompt.replace("[Sent automatically by Baba's server]", "").trim().split("\n")[0].trim();
  if (line.length <= SUGGEST_MAX) return line;
  const cut = line.slice(0, SUGGEST_MAX - 1);
  const atWord = cut.lastIndexOf(" ") > 20 ? cut.slice(0, cut.lastIndexOf(" ")) : cut;
  return `${atWord.replace(/[\s,.;:–-]+$/, "")}…`;
}

export function checkTemplate(input: { title: unknown; prompt: unknown }): { ok: true; title: string; prompt: string } | { ok: false; error: string } {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!title) return { ok: false, error: "Give the template a name." };
  if (title.length > TEMPLATE_TITLE_MAX) return { ok: false, error: `Keep the name under ${TEMPLATE_TITLE_MAX} characters.` };
  if (!prompt) return { ok: false, error: "The template needs a request." };
  if (prompt.length > TEMPLATE_PROMPT_MAX) return { ok: false, error: `Keep the request under ${TEMPLATE_PROMPT_MAX} characters.` };
  return { ok: true, title, prompt };
}
