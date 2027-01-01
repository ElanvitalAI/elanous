import type { DocNode, DocTree } from './doc-tree.js';

type ColumnType = 'text' | 'number' | 'money' | 'date';
type Sheet = { name: string; columns: { title: string; type: ColumnType }[]; rows: unknown[][] };
const text = (node: DocNode): string => typeof node.value === 'string' ? node.value : (node.children ?? []).map(text).join('');

/** Convert tables without changing the neutral tree. The writer owns workbook serialization. */
export function toWorkbook(tree: DocTree, path: string): Sheet[] {
  const sheets: Sheet[] = [];
  const used = new Set(['목록']);
  let heading = tree.title || 'Table';
  const visit = (node: DocNode) => {
    if (node.type === 'heading') heading = text(node) || heading;
    if (node.type !== 'table') { node.children?.forEach(visit); return; }
    const base = heading.replace(/[\\/?*\[\]:]/gu, '_').replace(/^'+|'+$/gu, '').slice(0, 31) || 'Table'; // not-policy: Excel sheet names have at most 31 characters
    let name = base, n = 1; // not-policy: duplicate suffixes start at one
    while (used.has(name.toLowerCase())) { const suffix = ` (${n++})`; name = base.slice(0, 31 - suffix.length) + suffix; }
    used.add(name.toLowerCase());
    const grid: string[][] = [];
    for (const [r, row] of (node.children ?? []).entries()) {
      grid[r] ??= [];
      let c = 0;
      for (const cell of row.children ?? []) {
        if (cell.covered) { c++; continue; }
        while (grid[r]![c] !== undefined) c++;
        const value = text(cell).trim();
        const height = typeof cell.rowspan === 'number' ? cell.rowspan : 1; // not-policy: default span is one cell
        const width = typeof cell.colspan === 'number' ? cell.colspan : 1; // not-policy: default span is one cell
        for (let y = r; y < r + height; y++) {
          grid[y] ??= [];
          for (let x = c; x < c + width; x++) grid[y]![x] = value;
        }
        c++;
      }
    }
    const width = Math.max(0, ...grid.map(row => row.length));
    if (!width) return;
    const order = Array.from({ length: width }, (_, i) => i);
    const idColumn = order.find(i => (grid[0]?.[i] ?? '').trim().toLowerCase() === 'id' || grid.slice(1).some(row => /\b(?:REQ|API|SVC)-[\p{L}\p{N}_-]+\b/u.test(row[i] ?? '')));
    if (idColumn !== undefined) order.unshift(...order.splice(idColumn, 1)); // not-policy: move the identified column to the first position
    const rows = grid.slice(1).map(row => order.map(i => row[i] ?? ''));
    const types: ColumnType[] = Array.from({ length: width }, (_, i) => {
      const values = rows.map(row => row[i]!).filter(Boolean);
      if (!values.length) return 'text';
      if (values.every(v => /^\d{4}-\d\d-\d\d$/u.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v)) return 'date';
      if (values.every(v => /^[-+]?\d+(?:\.\d+)?$/u.test(v))) return 'number';
      if (values.every(v => /^(?:₩|\$)\s*[-+]?\d[\d,]*(?:\.\d+)?$/u.test(v))) return 'money';
      return 'text';
    });
    const columns = types.map((type, i) => ({ title: grid[0]?.[order[i]!] ?? '', type }));
    sheets.push({ name, columns, rows: rows.map(row => row.map((v, i) => !v ? null : types[i] === 'number' ? Number(v) : types[i] === 'money' ? Number(v.slice(1).replace(/,/gu, '').trim()) : v)) });
  };
  tree.children.forEach(visit);
  return [{ name: '목록', columns: [{ title: 'Sheet', type: 'text' }, { title: 'Source', type: 'text' }], rows: sheets.map(sheet => [sheet.name, path]) }, ...sheets];
}
