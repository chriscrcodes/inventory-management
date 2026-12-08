// CSV export helpers (no dependencies).

// Characters that make Excel / Sheets treat a cell as a formula when it is the first
// character. Inventory names and locations are free text, so an exported cell such as
// "=HYPERLINK(...)" would execute when the file is opened (CSV injection). Prefixing a
// single quote makes spreadsheets show it as plain text.
const FORMULA_TRIGGERS = /^[=+\-@\t\r]/;

export function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";

  // Numbers are written as-is so a legitimate negative value stays numeric instead of
  // being text-escaped by the formula guard below.
  if (typeof value === "number")
    return Number.isFinite(value) ? String(value) : "";

  let text = String(value);
  if (FORMULA_TRIGGERS.test(text)) text = `'${text}`;

  // RFC 4180: quote cells containing a comma, quote or line break, and double any quotes.
  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/**
 * Build CSV text.
 * @param {Array<{header: string, value: (row: object) => any}>} columns
 * @param {object[]} rows
 */
export function toCsv(columns, rows) {
  const lines = [columns.map((c) => escapeCsvCell(c.header)).join(",")];
  for (const row of rows) {
    lines.push(columns.map((c) => escapeCsvCell(c.value(row))).join(","));
  }
  // CRLF line endings are what RFC 4180 and Excel expect.
  return lines.join("\r\n") + "\r\n";
}

/** Trigger a browser download of CSV text. */
export function downloadCsv(filename, csvText) {
  // The BOM (﻿) makes Excel detect UTF-8; without it Japanese text is garbled.
  const blob = new Blob(["﻿", csvText], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
