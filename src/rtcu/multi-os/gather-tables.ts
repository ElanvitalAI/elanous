import { readFileSync, writeFileSync, renameSync, unlinkSync, openSync, closeSync, fstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';

export interface TablePart { part: string; pc: string; file: string }
export interface GatheredTables { csv: string; xlsx: string; included: string[]; missing: string[]; mismatched: string[]; summary: string; pageHtml: string }

/** Only call with verified, locally staged files. Expected parts define the original order. */
export function gatherTables(expected: readonly string[], files: readonly TablePart[], output: { csv: string; xlsx: string }): GatheredTables {
  if (!expected.length || expected.some(x => !x) || new Set(expected).size !== expected.length) throw Error('Expected parts must be unique and nonempty');
  if (!output.csv || !output.xlsx || output.csv === output.xlsx || files.some(f => !f.part || !f.pc || !f.file)) throw Error('Invalid table input');
  const byPart = new Map<string, TablePart[]>();
  for (const file of files) {
    if (!expected.includes(file.part)) throw Error(`Unexpected part: ${file.part}`);
    const list = byPart.get(file.part) ?? [];
    list.push(file); byPart.set(file.part, list);
  }
  let headings: string[] | undefined;
  const included: string[] = [], mismatched: string[] = [], missing: string[] = [];
  const rows: string[][] = [];
  const usedFiles = new Set<string>();
  for (const part of expected) {
    const candidates = byPart.get(part) ?? [];
    if (!candidates.length) { missing.push(part); continue; }
    let selected: { file: TablePart; table: string[][] } | undefined;
    let different = false;
    for (const file of candidates) {
      let result: { table: string[][]; identity: string };
      try { result = readTable(file.file); } catch { continue; }
      if (headings && JSON.stringify(headings) !== JSON.stringify(result.table[0])) { different = true; continue; }
      if (usedFiles.has(result.identity)) throw Error('One result file was submitted for different parts');
      usedFiles.add(result.identity);
      selected = { file, table: result.table }; break;
    }
    if (!selected) { (different ? mismatched : missing).push(part); continue; }
    headings ??= selected.table[0]!;
    included.push(part);
    for (const row of selected.table.slice(1)) rows.push([selected.file.pc, part, ...row]);
  }
  if (!headings) throw Error('No readable result table');
  const summary = `${included.length} of ${expected.length} parts included` +
    (missing.length ? `; missing: ${missing.join(', ')}` : '') +
    (mismatched.length ? `; mismatched headings: ${mismatched.join(', ')}` : '') +
    (included.length !== expected.length ? '; incomplete' : '');
  const table = [['PC', 'Part', ...headings], ...rows, [summary]];
  const csv = table.map(row => row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n';
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(table), 'Results');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  // Stage both before publishing either. Never overwrite an input result.
  if (files.some(f => f.file === output.csv || f.file === output.xlsx)) throw Error('Output would overwrite an input');
  const suffix = `.tmp-${randomUUID()}`;
  const tmpCsv = output.csv + suffix, tmpXlsx = output.xlsx + suffix;
  try {
    writeFileSync(tmpCsv, csv, { flag: 'wx' }); writeFileSync(tmpXlsx, buffer, { flag: 'wx' });
    renameSync(tmpCsv, output.csv); renameSync(tmpXlsx, output.xlsx);
  } finally { for (const p of [tmpCsv, tmpXlsx]) try { unlinkSync(p); } catch { /* already moved or not created */ } }
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const head = ['PC', 'Part', ...headings].map(cell => `<th scope="col">${escape(cell)}</th>`).join('');
  const body = rows.map(row => `<tr>${row.map(cell => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('');
  const places = Array.from({ length: 8 }, (_, index) => `<div data-place="${index + 1}"></div>`).join('');
  const pageHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Results</title><style>section{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px} [data-place]{min-height:80px;border:1px solid #E3E6EE}</style></head><body><main><h1>Results</h1><p>${escape(summary)}</p><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table><section aria-label="Empty places">${places}</section></main></body></html>`;
  return { ...output, included, missing, mismatched, summary, pageHtml };
}

function readTable(file: string): { table: string[][]; identity: string } {
  const fd = openSync(file, 'r');
  let bytes: Buffer, identity: string;
  try {
    const stat = fstatSync(fd, { bigint: true });
    identity = `${stat.dev}:${stat.ino}`;
    bytes = readFileSync(fd);
  } finally { closeSync(fd); }
  let wb: XLSX.WorkBook;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) wb = XLSX.read(bytes, { type: 'buffer', cellFormula: true });
  else {
    let text: string;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
    else {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { text = new TextDecoder('windows-1252').decode(bytes); }
    }
    return { table: parseCsv(text.replace(/^\uFEFF/, '')), identity };
  }
  if (wb.SheetNames.length !== 1) throw Error('Expected one sheet');
  const sheet = wb.Sheets[wb.SheetNames[0]!]!;
  const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1:A1');
  const result: string[][] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: string[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell?.f || cell?.t === 'e' || (cell?.t === 'n' && (!Number.isFinite(cell.v) || Math.abs(cell.v) >= 1e15))) throw Error('Cell cannot be preserved safely');
      row.push(cell == null ? '' : String(cell.v ?? ''));
    }
    result.push(row);
  }
  if (!result[0]?.some(Boolean)) throw Error('Missing headings');
  return { table: result, identity };
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], field = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) { if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else { quoted = false; closed = true; } } else field += ch; continue; }
    if (ch === '"') { if (field || closed) throw Error('Malformed CSV'); quoted = true; continue; }
    if (ch === ',' || ch === '\n' || ch === '\r') {
      row.push(field); field = ''; closed = false;
      if (ch !== ',') { rows.push(row); row = []; if (ch === '\r' && text[i + 1] === '\n') i++; }
    } else { if (closed) throw Error('Malformed CSV'); field += ch; }
  }
  if (quoted) throw Error('Malformed CSV');
  if (field || row.length || closed) { row.push(field); rows.push(row); }
  if (!rows[0]?.some(Boolean) || rows.some(r => r.length !== rows[0]!.length)) throw Error('Invalid CSV table');
  return rows;
}
