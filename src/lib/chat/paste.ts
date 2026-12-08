/** Screenshots and files pasted into Ask Baba's message box. */

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * A pasted screenshot arrives as "image.png" (or with no name): give it a readable one, like
 * "Screenshot 2026-12-08 14.32.05.png", so it's clear in the chat which picture was sent.
 */
export function namePastedFile(file: File, index = 0, now = new Date()): File {
  const generic = !file.name || /^(image|blob)(\.\w+)?$/i.test(file.name);
  if (!generic) return file;
  const ext = file.type.split("/")[1]?.replace("jpeg", "jpg").replace(/\W.*/, "") || "png";
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
  return new File([file], `Screenshot ${stamp}${index > 0 ? ` (${index + 1})` : ""}.${ext}`, { type: file.type, lastModified: file.lastModified });
}

/**
 * The files on the clipboard (a screenshot just taken, an image copied from a web page, files
 * copied in File Explorer / Finder). When the clipboard also has other plain text (e.g. cells copied from
 * Excel, which come with a picture of themselves), the text is what's pasted, not a picture.
 */
export function clipboardFiles(data: Pick<DataTransfer, "items" | "getData"> | null): File[] {
  if (!data) return [];
  const files = Array.from(data.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  if (files.length === 0) return [];
  // Files copied in Finder also put their names on the clipboard as text: still files
  const text = data.getData("text/plain").trim();
  if (text && !text.split(/\r?\n/).every((line) => files.some((f) => f.name === line.trim().split(/[\\/]/).pop()))) return [];
  return files.map((file, i) => namePastedFile(file, i));
}
