// Read untrusted XLSX archives without handing their compressed bytes to SheetJS.
// Rebuild a ZIP from bounded, verified entries first: ZIP metadata alone cannot
// be trusted to constrain a decompressor.
import { inflateRawSync } from 'node:zlib';
import * as XLSX from 'xlsx';
import excelReadPolicy from '../../../policies/excel-read.json';

export const EXCEL_MAX_EXPANDED_BYTES = excelReadPolicy.expandedBytes;
const EXCEL_MAX_ENTRIES = excelReadPolicy.entries;
const EXCEL_MAX_CELLS = excelReadPolicy.cells;
const EXCEL_MAX_TEXT_BYTES = excelReadPolicy.textBytes;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  return c >>> 0;
});
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = (c >>> 8) ^ crcTable[(c ^ byte) & 255]!;
  return (c ^ 0xffffffff) >>> 0;
}
function invalid(): never { throw new Error('Invalid, damaged, protected, or unsupported Excel file'); }

/** Verify the central directory and boundedly inflate every entry before rebuilding the archive. */
function safeArchive(input: Buffer): Buffer {
  let eocd = -1;
  for (let p = input.length - 22; p >= Math.max(0, input.length - 65557); p--) {
    if (input.readUInt32LE(p) === 0x06054b50 && p + 22 + input.readUInt16LE(p + 20) === input.length) { eocd = p; break; }
  }
  if (eocd < 0 || input.readUInt16LE(eocd + 4) || input.readUInt16LE(eocd + 6)) invalid();
  const count = input.readUInt16LE(eocd + 10);
  const start = input.readUInt32LE(eocd + 16);
  const length = input.readUInt32LE(eocd + 12);
  if (!count || count > EXCEL_MAX_ENTRIES || count !== input.readUInt16LE(eocd + 8) || start + length !== eocd) invalid();
  const entries: { name: string; data: Buffer }[] = [];
  const names = new Set<string>();
  let p = start, expanded = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > eocd || input.readUInt32LE(p) !== 0x02014b50) invalid();
    const flags = input.readUInt16LE(p + 8), method = input.readUInt16LE(p + 10);
    const checksum = input.readUInt32LE(p + 16), compressed = input.readUInt32LE(p + 20), size = input.readUInt32LE(p + 24);
    const nl = input.readUInt16LE(p + 28), el = input.readUInt16LE(p + 30), cl = input.readUInt16LE(p + 32);
    const local = input.readUInt32LE(p + 42), end = p + 46 + nl + el + cl;
    if (end > eocd || flags & 1 || ![0, 8].includes(method) || compressed === 0xffffffff || size === 0xffffffff) invalid();
    const nameBytes = input.subarray(p + 46, p + 46 + nl);
    const name = nameBytes.toString('utf8');
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').some(part => part === '..' || part === '.') || names.has(name.toLowerCase())) invalid();
    names.add(name.toLowerCase());
    if (local + 30 > start || input.readUInt32LE(local) !== 0x04034b50 || input.readUInt16LE(local + 6) !== flags || input.readUInt16LE(local + 8) !== method) invalid();
    const lnl = input.readUInt16LE(local + 26), lel = input.readUInt16LE(local + 28), dataStart = local + 30 + lnl + lel;
    if (dataStart + compressed > start || !input.subarray(local + 30, local + 30 + lnl).equals(nameBytes)) invalid();
    expanded += size;
    if (expanded > EXCEL_MAX_EXPANDED_BYTES) throw new Error('Excel file exceeds the 20 MB expanded size limit');
    const bytes = input.subarray(dataStart, dataStart + compressed);
    let data: Buffer;
    try { data = method === 0 ? Buffer.from(bytes) : inflateRawSync(bytes, { maxOutputLength: Math.max(1, size + 1) }); }
    catch { invalid(); }
    if (data.length !== size || crc32(data) !== checksum) invalid();
    if (!name.endsWith('/')) entries.push({ name, data });
    p = end;
  }
  if (p !== eocd || !names.has('[content_types].xml') || !names.has('xl/workbook.xml')) invalid();
  const archive = XLSX.CFB.utils.cfb_new();
  for (const entry of entries) XLSX.CFB.utils.cfb_add(archive, entry.name, entry.data);
  return XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer;
}

/** Sheet names and cell addresses preserve table structure; formulas are not evaluated. */
export function extractExcel(input: Buffer): string {
  let workbook: XLSX.WorkBook;
  try { workbook = XLSX.read(safeArchive(input), { type: 'buffer', sheetStubs: true, cellFormula: true, WTF: true }); }
  catch (error) { throw new Error(`Cannot read Excel file: ${error instanceof Error ? error.message : 'invalid file'}`); }
  if (!workbook.SheetNames.length || workbook.SheetNames.length > 128) throw new Error('Excel file has no sheets or exceeds the 128 sheet limit');
  const lines = ['Excel workbook. Formula values are cached and may be stale; formulas are not recalculated.'];
  let cells = 0, bytes = Buffer.byteLength(lines[0]!);
  const add = (line: string) => {
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > EXCEL_MAX_TEXT_BYTES) throw new Error('Excel file exceeds the 2 MB extracted text limit');
    lines.push(line);
  };
  for (const name of workbook.SheetNames) {
    add(`Sheet: ${JSON.stringify(name)}`);
    const sheet = workbook.Sheets[name];
    if (!sheet) throw new Error('Excel file has a missing sheet');
    const addresses = Object.keys(sheet).filter(key => /^[A-Z]+[1-9][0-9]*$/.test(key));
    cells += addresses.length;
    if (cells > EXCEL_MAX_CELLS) throw new Error('Excel file exceeds the 100000 cell limit');
    addresses.sort((a, b) => { const x = XLSX.utils.decode_cell(a), y = XLSX.utils.decode_cell(b); return x.r - y.r || x.c - y.c; });
    for (const address of addresses) {
      const cell = sheet[address];
      if (!cell) continue;
      if (cell.f && cell.v == null) { add(`${address}: [formula has no cached value]`); continue; }
      if (cell.t === 'e') { add(`${address}: [Excel error ${JSON.stringify(cell.w ?? String(cell.v))}]`); continue; }
      if (['s', 'str', 'n', 'b', 'd'].includes(cell.t) && cell.v != null) add(`${address}: ${JSON.stringify(cell.v)}${cell.f ? ' [cached formula value]' : ''}`);
    }
  }
  return lines.join('\n');
}
