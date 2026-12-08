import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboardFiles, namePastedFile } from "../../src/lib/chat/paste";

/** A clipboard like the browser's: some files and some text. */
function clipboard(files: File[], text = "") {
  return {
    items: [...files.map((f) => ({ kind: "file", getAsFile: () => f })), ...(text ? [{ kind: "string", getAsFile: () => null }] : [])] as unknown as DataTransferItemList,
    getData: (type: string) => (type === "text/plain" ? text : ""),
  };
}

test("a screenshot pasted with Ctrl+V becomes a file with a readable name", () => {
  const shot = new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" });
  const [file] = clipboardFiles(clipboard([shot]));
  assert.match(file.name, /^Screenshot \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png$/);
  assert.equal(file.type, "image/png");
  assert.equal(file.size, 4);
  const when = new Date(2026, 11, 8, 14, 32, 5);
  assert.equal(namePastedFile(new File(["x"], "", { type: "image/jpeg" }), 1, when).name, "Screenshot 2026-12-08 14.32.05 (2).jpg");
  assert.equal(namePastedFile(new File(["x"], "invoice.pdf", { type: "application/pdf" })).name, "invoice.pdf", "real names are kept");
});

test("text is pasted as text, not as a picture", () => {
  const picture = new File(["x"], "image.png", { type: "image/png" });
  assert.deepEqual(clipboardFiles(clipboard([], "hello")), []);
  // Excel cells come with a picture of themselves: the text wins
  assert.deepEqual(clipboardFiles(clipboard([picture], "A1\tB1")), []);
  assert.deepEqual(clipboardFiles(null), []);
});

test("files copied in Finder / File Explorer are attached (their names on the clipboard don't count as text)", () => {
  const a = new File(["x"], "menu.pdf", { type: "application/pdf" });
  const b = new File(["y"], "logo.png", { type: "image/png" });
  assert.deepEqual(clipboardFiles(clipboard([a, b], "menu.pdf\nlogo.png")).map((f) => f.name), ["menu.pdf", "logo.png"]);
  assert.deepEqual(clipboardFiles(clipboard([a], "/Users/me/Desktop/menu.pdf")).map((f) => f.name), ["menu.pdf"]);
});
