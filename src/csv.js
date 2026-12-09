// Spreadsheet formula injection is possible even when CSV quoting is correct.
export function csvCell(value) {
  let text =
    typeof value === "object" && value !== null
      ? JSON.stringify(value)
      : String(value ?? "");
  if (typeof value !== "number" && /^[\s]*[=+\-@]/.test(text))
    text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export function toCsv(rows, columns) {
  return (
    "\ufeff" +
    [
      columns.map((c) => csvCell(c.label || c.key)).join(","),
      ...rows.map((row) => columns.map((c) => csvCell(row[c.key])).join(",")),
    ].join("\r\n")
  );
}
