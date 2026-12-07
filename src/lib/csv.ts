/**
 * Spreadsheet-safe CSV (opens in Excel, Google Sheets and Numbers).
 * Every value is quoted, and text starting with = + - @ (or a tab / carriage return) gets a leading
 * apostrophe, so a value typed by someone else (e.g. a website visitor) can't run as a formula.
 * Starts with a byte-order mark so Excel reads accents and other languages correctly.
 */
export function toCsv(rows: (string | number | null | undefined)[][]) {
  const cell = (value: string | number | null | undefined) => {
    if (value === null || value === undefined) return '""';
    let text = String(value);
    if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  return `﻿${rows.map((row) => row.map(cell).join(",")).join("\r\n")}`;
}

/** Saves CSV text as a file in the browser. */
export function downloadCsvFile(csv: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
