// Read an untrusted HWPX without giving compressed data to an unbounded ZIP parser.
import { inflateRawSync } from 'node:zlib';
import { posix } from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import limits from '../policies/excel-read.json';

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
function invalid(): never { throw new Error('Invalid or damaged HWPX document'); }
function hwpxProtected(): never { throw new Error('This HWPX document is password-protected; remove its password in Hangul and attach it again.'); }

export function boundedOfficeEntries(input: Buffer, format: 'HWPX' | 'PowerPoint' = 'HWPX'): Map<string, Buffer> {
  const invalid = (): never => { throw new Error(`Invalid or damaged ${format} document`); };
  const protectedDocument = (): never => { if (format === 'HWPX') return hwpxProtected(); throw new Error('This PowerPoint document is password-protected; remove its password and attach it again.'); };
  let eocd = -1;
  for (let p = input.length - 22; p >= Math.max(0, input.length - 65557); p--) {
    if (input.readUInt32LE(p) === 0x06054b50 && p + 22 + input.readUInt16LE(p + 20) === input.length) { eocd = p; break; }
  }
  if (eocd < 0 || input.readUInt16LE(eocd + 4) || input.readUInt16LE(eocd + 6)) invalid();
  const count = input.readUInt16LE(eocd + 10), start = input.readUInt32LE(eocd + 16), length = input.readUInt32LE(eocd + 12);
  if (!count || count > limits.entries || count !== input.readUInt16LE(eocd + 8) || start + length !== eocd) invalid();
  const out = new Map<string, Buffer>(), seen = new Set<string>();
  let p = start, expanded = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > eocd || input.readUInt32LE(p) !== 0x02014b50) invalid();
    const flags = input.readUInt16LE(p + 8), method = input.readUInt16LE(p + 10), checksum = input.readUInt32LE(p + 16);
    const compressed = input.readUInt32LE(p + 20), size = input.readUInt32LE(p + 24);
    const nl = input.readUInt16LE(p + 28), el = input.readUInt16LE(p + 30), cl = input.readUInt16LE(p + 32);
    const local = input.readUInt32LE(p + 42), end = p + 46 + nl + el + cl;
    if (end > eocd) invalid();
    if (flags & 1) protectedDocument();
    if (![0, 8].includes(method) || compressed === 0xffffffff || size === 0xffffffff) invalid();
    const nameBytes = input.subarray(p + 46, p + 46 + nl), name = nameBytes.toString('utf8');
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').some(part => part === '..' || part === '.') || seen.has(name.toLowerCase())) invalid();
    seen.add(name.toLowerCase());
    if (local + 30 > start || input.readUInt32LE(local) !== 0x04034b50 || input.readUInt16LE(local + 6) !== flags || input.readUInt16LE(local + 8) !== method) invalid();
    const dataStart = local + 30 + input.readUInt16LE(local + 26) + input.readUInt16LE(local + 28);
    if (dataStart + compressed > start || !input.subarray(local + 30, local + 30 + input.readUInt16LE(local + 26)).equals(nameBytes)) invalid();
    expanded += size;
    if (expanded > limits.expandedBytes) throw new Error(`${format} file exceeds the 20 MB expanded size limit`);
    let data: Buffer;
    try { data = method === 0 ? Buffer.from(input.subarray(dataStart, dataStart + compressed)) : inflateRawSync(input.subarray(dataStart, dataStart + compressed), { maxOutputLength: Math.max(1, size + 1) }); }
    catch { return invalid(); }
    if (data.length !== size || crc32(data) !== checksum) invalid();
    if (!name.endsWith('/')) out.set(name, data);
    p = end;
  }
  if (p !== eocd) invalid();
  return out;
}

type Node = Record<string, unknown>;
const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, trimValues: false, parseTagValue: false, processEntities: true });
function xml(bytes: Buffer | undefined): Node[] {
  if (!bytes) invalid();
  const text = bytes.toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) invalid();
  return parser.parse(text) as Node[];
}
function localName(key: string): string { return key.split(':').pop()!; }
function element(node: Node): string { return Object.keys(node).find(k => k !== ':@') ?? ''; }
function children(node: Node): Node[] { const value = node[element(node)]; return Array.isArray(value) ? value as Node[] : []; }
function attr(node: Node, name: string): string {
  const attrs = node[':@'] as Record<string, string> | undefined;
  const key = Object.keys(attrs ?? {}).find(k => localName(k.replace(/^@_/, '')) === name);
  return key ? String(attrs![key]) : '';
}
function descendants(nodes: Node[], tag: string): Node[] {
  const out: Node[] = [];
  const walk = (list: Node[]) => { for (const n of list) { if (localName(element(n)) === tag) out.push(n); walk(children(n)); } };
  walk(nodes); return out;
}

/** Extract section text in package spine order, retaining table row and cell addresses. */
export function extractHwpxBytes(input: Buffer, markdown = false): string {
  const files = boundedOfficeEntries(input);
  if (files.get('mimetype')?.toString('utf8') !== 'application/hwp+zip') throw new Error('Invalid HWPX MIME type');
  const manifest = files.get('META-INF/manifest.xml');
  if (manifest && descendants(xml(manifest), 'encryption-data').length) hwpxProtected();
  const packageXml = xml(files.get('Contents/content.hpf'));
  const items = new Map(descendants(packageXml, 'item').map(n => [attr(n, 'id'), attr(n, 'href')]));
  const refs = descendants(packageXml, 'itemref');
  const sections: string[] = [];
  for (const ref of refs) {
    const href = items.get(attr(ref, 'idref'));
    if (!href || href.includes('\\') || href.startsWith('/') || /^[a-z]+:/i.test(href)) invalid();
    const path = posix.normalize(href.startsWith('Contents/') ? href : posix.join('Contents', href));
    if (!path.startsWith('Contents/')) invalid();
    if (/section[^/]*\.xml$/i.test(path)) sections.push(path);
  }
  if (!sections.length) throw new Error('HWPX document has no sections in its spine');
  const lines: string[] = [];
  let current = '';
  const flush = () => { if (current.trim()) lines.push(current.trim()); current = ''; };
  const walk = (nodes: Node[], inText = false) => {
    for (const node of nodes) {
      const key = element(node), tag = localName(key);
      if (key === '#text') { if (inText) current += String(node[key]); continue; }
      if (tag === 'tbl') {
        flush();
        const seen = new Set<string>();
        const rows = children(node).filter(n => localName(element(n)) === 'tr');
        const coordinates = (cell: Node) => {
          const address = descendants(children(cell), 'cellAddr')[0];
          const row = address ? attr(address, 'rowAddr') : '', col = address ? attr(address, 'colAddr') : '';
          return { row: /^\d+$/.test(row) ? Number(row) : Infinity, col: /^\d+$/.test(col) ? Number(col) : Infinity };
        };
        rows.sort((a, b) => {
          const first = (row: Node) => Math.min(...children(row).filter(n => localName(element(n)) === 'tc').map(c => coordinates(c).row));
          return first(a) - first(b);
        });
        const table: string[][] = [];
        for (const row of rows) {
          const cells: string[] = [];
          const rowCells = children(row).filter(n => localName(element(n)) === 'tc');
          rowCells.sort((a, b) => coordinates(a).col - coordinates(b).col);
          for (const cell of rowCells) {
            const address = descendants(children(cell), 'cellAddr')[0];
            const rowAddr = address ? attr(address, 'rowAddr') : '', colAddr = address ? attr(address, 'colAddr') : '';
            const label = /^\d+$/.test(rowAddr) && /^\d+$/.test(colAddr) ? `R${Number(rowAddr) + 1}C${Number(colAddr) + 1}` : '';
            if (label && seen.has(label)) continue;
            if (label) seen.add(label);
            const before = lines.length;
            walk(children(cell)); flush();
            const value = lines.splice(before).join(' ');
            cells.push(markdown ? value : label ? `${label}: ${value}` : value);
          }
          if (cells.length) { if (markdown) table.push(cells); else lines.push(cells.join(' | ')); }
        }
        if (markdown && table.length) {
          const width = Math.max(...table.map(row => row.length));
          const render = (row: string[]) => `| ${Array.from({ length: width }, (_, i) => (row[i] ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>')).join(' | ')} |`;
          lines.push('', render(table[0]!), render(Array.from({ length: width }, () => '---')), ...table.slice(1).map(render), '');
        }
      } else if (tag === 'p') { flush(); walk(children(node)); flush(); }
      else if (tag === 't') walk(children(node), true);
      else if (tag === 'tab' && inText) current += '\t';
      else if (tag === 'lineBreak' && inText) current += '\n';
      else walk(children(node), inText);
    }
  };
  for (const section of sections) { walk(xml(files.get(section))); flush(); }
  return lines.join('\n');
}
