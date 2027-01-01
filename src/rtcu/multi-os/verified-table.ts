/** The exact bytes a table travels in: CSV with a byte order mark, so Excel reads Korean. Windows writes these and the Mac expects these. */
export const tableBytes = (rows: readonly (readonly string[])[]): Buffer =>
  Buffer.from('\uFEFF' + rows.map(r => r.map(c => `"${String(c).replaceAll('"', '""')}"`).join(',')).join('\r\n'), 'utf8');

// Parse the exported CSV, not the plan, so later consumers see only verified Windows bytes.
export function verifiedTable(bytes: Uint8Array, expected: readonly (readonly string[])[]): string[][] | null {
  let csv: string;
  try { csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
  if (!csv || !expected.length || !expected[0]?.length) return null;
  const rows: string[][] = [];
  let row: string[] = [], i = 0;
  while (i < csv.length) {
    if (csv[i++] !== '"') return null;
    let cell = '', closed = false;
    while (i < csv.length) {
      const c = csv[i++]!;
      if (c !== '"') { cell += c; continue; }
      if (csv[i] === '"') { cell += '"'; i++; continue; }
      closed = true; break;
    }
    if (!closed) return null;
    row.push(cell);
    if (i === csv.length) { rows.push(row); break; }
    if (csv[i] === ',') { i++; continue; }
    if (csv.slice(i, i + 2) !== '\r\n') return null;
    i += 2;
    rows.push(row); row = [];
    if (i === csv.length) return null;
  }
  const columns = expected[0].length;
  if (rows.length !== expected.length || expected.some(r => r.length !== columns) ||
      rows.some((r, y) => r.length !== columns || r.some((v, x) => v !== expected[y]![x]))) return null;
  return rows;
}
