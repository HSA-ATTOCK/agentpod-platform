/**
 * "Pick from versions": Baba shows 2–4 versions of something (logos, homepage designs, taglines)
 * side by side and the person taps the one they like. This file only checks what Baba asked to
 * show and words the pick; the server finds the files and the chat card draws them.
 */

/** What a version can be shown as: a picture, an SVG drawing or a single web page. */
export type ChoiceFileKind = "image" | "svg" | "html";

export type ChoiceOption = {
  title: string;
  description?: string;
  /** Short text shown instead of (or under) a file, e.g. a tagline. */
  text?: string;
  file?: { id: string; name: string; kind: ChoiceFileKind };
};

/** One version as Baba asked for it: a file name in /mnt/session/outputs/ not yet looked up. */
export type ChoiceRequest = { title: string; description?: string; text?: string; fileName?: string; kind?: ChoiceFileKind };

export const MIN_CHOICES = 2;
export const MAX_CHOICES = 4;

const KINDS: Record<string, ChoiceFileKind> = { png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image", svg: "svg", html: "html", htm: "html" };

/** The kind of file a name is, or null when it can't be shown as a version. */
export function choiceKind(name: string): ChoiceFileKind | null {
  return KINDS[name.split(".").pop()?.toLowerCase() ?? ""] ?? null;
}

/** "/mnt/session/outputs/logos/logo-1.svg" → "logo-1.svg" (files are found by their name). */
export function fileNameOf(path: string): string {
  return path.trim().split(/[\\/]/).pop() ?? "";
}

const clean = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Checks show_choices' input. Returns the versions to look up, or the problem to tell Baba
 * (so it can fix the call), never throws.
 */
export function readChoices(input: Record<string, unknown>): { ok: true; question: string; options: ChoiceRequest[] } | { ok: false; error: string } {
  const question = clean(input.question, 200) || "Which one do you like best?";
  const raw = Array.isArray(input.options) ? input.options : [];
  if (raw.length < MIN_CHOICES || raw.length > MAX_CHOICES) {
    return { ok: false, error: `Give ${MIN_CHOICES} to ${MAX_CHOICES} options (you gave ${raw.length}).` };
  }
  const options: ChoiceRequest[] = [];
  const problems: string[] = [];
  raw.forEach((value, index) => {
    const option = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const title = clean(option.title, 60) || `Option ${index + 1}`;
    const description = clean(option.description, 200) || undefined;
    const text = clean(option.text, 400) || undefined;
    const path = clean(option.file, 300);
    if (!path && !text) {
      problems.push(`Option ${index + 1} ("${title}") needs a file or a text.`);
      return;
    }
    if (!path) {
      options.push({ title, description, text });
      return;
    }
    const fileName = fileNameOf(path);
    const kind = choiceKind(fileName);
    if (!kind) {
      problems.push(`Option ${index + 1}: "${fileName}" can't be shown. Use a png, jpg, webp or gif picture, an svg, or a single html page.`);
      return;
    }
    options.push({ title, description, text, fileName, kind });
  });
  if (problems.length) return { ok: false, error: problems.join(" ") };
  return { ok: true, question, options };
}

/** What's sent to Baba when the person taps a version. */
export function pickMessage(index: number, option: Pick<ChoiceOption, "title">): string {
  return `I pick option ${index + 1}: "${option.title}". Carry on with that one.`;
}
