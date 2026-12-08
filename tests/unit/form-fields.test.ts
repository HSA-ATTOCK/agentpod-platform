import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

/**
 * Form fields share their look (src/components/ui/input.tsx). Two mistakes made boxes look broken:
 * a multi-line box given the one-line style (40px tall, text against the top edge, white border),
 * and a size added after a shared style ("h-9", "w-32"), which Tailwind's CSS order can silently ignore.
 */

const ROOT = process.cwd();
function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (name.endsWith(".tsx")) yield path;
  }
}

test("multi-line boxes use the multi-line style", () => {
  const problems: string[] = [];
  for (const file of files(join(ROOT, "src"))) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/<textarea\b[^>]*?className=\{([^}]*)\}/g)) {
      if (/\binputClasses\b/.test(m[1])) problems.push(`${relative(ROOT, file)}:${text.slice(0, m.index).split("\n").length}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("shared field styles aren't resized by adding classes after them", () => {
  const problems: string[] = [];
  for (const file of files(join(ROOT, "src"))) {
    const text = readFileSync(file, "utf8");
    // e.g. cn(selectClasses, "h-8 …") or `${selectClasses} w-32`: use selectClassesFor({ size, width }) instead
    const pattern = /(?:cn\(\s*(?:inputClasses|selectClasses|textareaClasses)\s*,\s*"|\$\{(?:inputClasses|selectClasses|textareaClasses)\}\s)[^"`]*\b(h-\d+|w-(?!auto)[\w.]+|text-(?:xs|sm|base))\b/g;
    for (const m of text.matchAll(pattern)) problems.push(`${relative(ROOT, file)}:${text.slice(0, m.index).split("\n").length} (${m[1]})`);
  }
  assert.deepEqual(problems, []);
});
