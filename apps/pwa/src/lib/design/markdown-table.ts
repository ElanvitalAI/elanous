/** Operations use logical row indices: the header is row 0; the delimiter is not a row. */
export type TableOperation =
  | { kind: 'edit'; row: number; column: number; value: string }
  | { kind: 'insert'; row: number; cells: string[] };

function cellsOf(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (/(?<!\\)(?:\\\\)*\|$/.test(text)) text = text.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && text[i + 1] === '|') { cell += '|'; i++; }
    else if (text[i] === '\\' && text[i + 1] === '\\') { cell += '\\\\'; i++; }
    else if (text[i] === '|') { cells.push(cell.trim()); cell = ''; }
    else cell += text[i];
  }
  cells.push(cell.trim());
  return cells;
}

// Width of rendered text, not UTF-16 length or the extra Markdown escape byte.
function width(text: string): number {
  let result = 0;
  for (const char of text) {
    const n = char.codePointAt(0)!;
    if (/\p{Mark}/u.test(char) || n === 0x200d || (n >= 0xfe00 && n <= 0xfe0f)) continue;
    result += n >= 0x1100 && (n <= 0x115f || n === 0x2329 || n === 0x232a || (n >= 0x2e80 && n <= 0xa4cf) || (n >= 0xac00 && n <= 0xd7a3) || (n >= 0xf900 && n <= 0xfaff) || (n >= 0xfe10 && n <= 0xfe6f) || (n >= 0xff00 && n <= 0xff60) || (n >= 0xffe0 && n <= 0xffe6) || (n >= 0x1f300 && n <= 0x1faff) || (n >= 0x20000 && n <= 0x3fffd)) ? 2 : 1;
  }
  return result;
}

/** Replace exactly [start,end), leaving every byte outside that table untouched. */
export function transformMarkdownTable(source: string, start: number, end: number, operations: readonly TableOperation[]): string {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > source.length) throw new RangeError('Invalid table range');
  const original = source.slice(start, end);
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const trailing = original.endsWith('\n');
  const lines = original.split(/\r?\n/);
  if (trailing) lines.pop();
  if (lines.length < 2) throw new Error('Invalid Markdown table');
  const header = cellsOf(lines[0]);
  const delimiter = cellsOf(lines[1]);
  if (!header.length || header.length !== delimiter.length || !delimiter.every(cell => /^:?-{3,}:?$/.test(cell))) throw new Error('Invalid Markdown table delimiter');
  const rows = [header, ...lines.slice(2).map(cellsOf)];
  if (rows.some(row => row.length !== header.length)) throw new Error('Invalid Markdown table row');
  for (const op of operations) {
    if (!Number.isInteger(op.row)) throw new RangeError('Invalid row');
    if (op.kind === 'edit') {
      if (op.row < 0 || op.row >= rows.length || !Number.isInteger(op.column) || op.column < 0 || op.column >= header.length) throw new RangeError('Invalid cell');
      if (/[\r\n]/.test(op.value)) throw new Error('A cell cannot contain a newline');
      rows[op.row][op.column] = op.value;
    } else {
      if (op.row < 1 || op.row > rows.length || op.cells.length !== header.length) throw new RangeError('Invalid inserted row');
      if (op.cells.some(cell => /[\r\n]/.test(cell))) throw new Error('A cell cannot contain a newline');
      rows.splice(op.row, 0, [...op.cells]);
    }
  }
  const widths = header.map((_, column) => Math.max(3, ...rows.map(row => width(row[column])), delimiter[column].startsWith(':') && delimiter[column].endsWith(':') ? 4 : 3));
  const render = (row: string[]) => '| ' + row.map((cell, column) => cell.replace(/\|/g, '\\|') + ' '.repeat(widths[column] - width(cell))).join(' | ') + ' |';
  const rule = '| ' + delimiter.map((cell, column) => {
    const left = cell.startsWith(':') ? ':' : '';
    const right = cell.endsWith(':') ? ':' : '';
    return left + '-'.repeat(widths[column] - left.length - right.length) + right;
  }).join(' | ') + ' |';
  const output = [render(rows[0]), rule, ...rows.slice(1).map(render)].join(newline) + (trailing ? newline : '');
  return source.slice(0, start) + output + source.slice(end);
}
