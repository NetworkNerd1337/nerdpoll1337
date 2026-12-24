// CSV as RFC 4180 writes it (#133): fields split by commas, a field in double quotes may hold commas, line breaks,
// and doubled quotes. A byte-order mark at the start is dropped; CRLF and LF both end a record. Blank records are
// skipped. Errors say the line they start on.

export type CsvRecord = { line: number; fields: string[] };
export type ParsedCsv = { records: CsvRecord[]; error: string | null };

export function parseCsv(text: string): ParsedCsv {
  const records: CsvRecord[] = [];
  let source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  if (!source.endsWith("\n")) source += "\n";
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (quoted) {
      if (c === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n") line++;
        field += c;
      }
      continue;
    }
    if (c === '"') {
      if (field.trim() !== "" || wasQuoted) return { records, error: `Line ${line}: a quote in the middle of a field. Put the whole field in quotes, and double each quote inside it.` };
      field = "";
      quoted = true;
      wasQuoted = true;
    } else if (c === ",") {
      fields.push(wasQuoted ? field : field.trim());
      field = "";
      wasQuoted = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && source[i + 1] === "\n") i++;
      fields.push(wasQuoted ? field : field.trim());
      if (fields.length > 1 || fields[0] !== "") records.push({ line: start, fields });
      fields = [];
      field = "";
      wasQuoted = false;
      line++;
      start = line;
    } else if (wasQuoted) {
      if (c.trim() !== "") return { records, error: `Line ${line}: text after a closing quote. Double each quote inside a quoted field.` };
    } else field += c;
  }
  if (quoted) return { records, error: `Line ${start}: a quoted field is never closed.` };
  return { records, error: null };
}

/** One CSV field: quoted when it holds a comma, a quote, a line break, or space at either end. */
export function csvField(value: string): string {
  return /[",\r\n]|^\s|\s$/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
