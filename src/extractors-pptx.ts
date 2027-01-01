// Read an untrusted PowerPoint without giving compressed data to an unbounded ZIP parser.
import { inflateRawSync } from 'node:zlib';
import { closeSync, openSync, readSync } from 'node:fs';
import { boundedOfficeEntries } from './extractors-hwpx.js';
import powerpointLimits from '../policies/powerpoint-read.json';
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
function invalid(): never { throw new Error('Invalid or damaged PowerPoint document'); }
function protectedDocument(): never { throw new Error('This PowerPoint document is password-protected; remove its password in PowerPoint and attach it again.'); }

function entries(input: Buffer): Map<string, Buffer> {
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
    if (expanded > limits.expandedBytes) throw new Error('PowerPoint file exceeds the 20 MB expanded size limit');
    let data: Buffer;
    try { data = method === 0 ? Buffer.from(input.subarray(dataStart, dataStart + compressed)) : inflateRawSync(input.subarray(dataStart, dataStart + compressed), { maxOutputLength: Math.max(1, size + 1) }); }
    catch { invalid(); }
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

function textOf(nodes: Node[]): string {
  return descendants(nodes, 'p').map(p => descendants(children(p), 't').map(t => children(t).map(n => String(n['#text'] ?? '')).join('')).join('')).filter(Boolean).join('\n');
}
function relationships(files: Map<string, Buffer>, part: string): Map<string, { target: string; type: string }> {
  const name = posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
  const data = files.get(name);
  if (!data) return new Map();
  const result = new Map<string, { target: string; type: string }>();
  for (const r of descendants(xml(data), 'Relationship')) {
    if (attr(r, 'TargetMode').toLowerCase() === 'external') continue;
    const target = attr(r, 'Target');
    if (!target || target.includes('\\') || /^[a-z]+:/i.test(target)) invalid();
    const resolved = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(part), target));
    if (resolved.startsWith('../')) invalid();
    result.set(attr(r, 'Id'), { target: resolved, type: attr(r, 'Type') });
  }
  return result;
}

/** Read slide and note relationships rather than relying on numbered filenames. */
export function extractPptxBytes(input: Buffer, markdown = false): string {
  const files = entries(input);
  const presentation = 'ppt/presentation.xml';
  const rels = relationships(files, presentation);
  const slides = descendants(xml(files.get(presentation)), 'sldId');
  const result: string[] = [], outline: string[] = [];
  for (const [index, slideRef] of slides.entries()) {
    const relation = rels.get(String((slideRef[':@'] as Record<string, string> | undefined)?.['@_r:id'] ?? ''));
    if (!relation || !relation.type.endsWith('/slide')) invalid();
    const slide = xml(files.get(relation.target));
    const root = descendants(slide, 'sld')[0];
    const hidden = root && ['0', 'false'].includes(attr(root, 'show').toLowerCase());
    const tree = descendants(slide, 'spTree')[0];
    const shapes = tree ? children(tree) : [];
    const items: { title: boolean; x: number; y: number; text: string; order: number }[] = [];
    let pictures = 0;
    const walk = (nodes: Node[]) => {
      for (const node of nodes) {
        const tag = localName(element(node));
        if (tag === 'pic') { pictures++; continue; }
        if (tag === 'grpSp') { walk(children(node)); continue; }
        if (tag !== 'sp' && tag !== 'graphicFrame') continue;
        const ph = descendants(children(node), 'ph')[0];
        const title = !!ph && ['title', 'ctrTitle'].includes(attr(ph, 'type'));
        const off = descendants(children(node), 'off')[0];
        const x = off ? Number(attr(off, 'x')) || 0 : 0, y = off ? Number(attr(off, 'y')) || 0 : 0;
        const table = descendants(children(node), 'tbl')[0];
        const rows = table ? descendants(children(table), 'tr').map(row => children(row).filter(c => localName(element(c)) === 'tc').map(cell => textOf(children(cell)).replace(/\n/g, ' '))) : [];
        const text = table ? markdown && rows.length ? (() => {
          const width = Math.max(...rows.map(row => row.length));
          const line = (row: string[]) => `| ${Array.from({ length: width }, (_, i) => (row[i] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`;
          return [line(rows[0]!), line(Array.from({ length: width }, () => '---')), ...rows.slice(1).map(line)].join('\n');
        })() : rows.map(row => row.join(' | ')).join('\n') : textOf(children(node));
        if (text) items.push({ title, x, y, text, order: items.length });
      }
    };
    walk(shapes);
    items.sort((a, b) => Number(b.title) - Number(a.title) || a.y - b.y || a.x - b.x || a.order - b.order);
    const title = items.find(i => i.title)?.text ?? '(untitled)';
    outline.push(`${index + 1}. ${title}${hidden ? ' [hidden]' : ''}`);
    result.push(`# Slide ${index + 1}${hidden ? ' [hidden]' : ''}`, ...(markdown ? items.map(i => `\n${i.text}\n`) : items.map(i => i.text)));
    result.push(`Pictures: ${pictures} (not read)`);
    const notes = [...relationships(files, relation.target).values()].find(r => r.type.endsWith('/notesSlide'));
    if (notes) {
      const noteXml = xml(files.get(notes.target));
      const noteShapes = descendants(noteXml, 'sp').filter(shape => {
        const ph = descendants(children(shape), 'ph')[0];
        return !ph || !['sldImg', 'sldNum', 'hdr', 'ftr', 'dt'].includes(attr(ph, 'type'));
      });
      const noteText = noteShapes.map(n => textOf(children(n))).filter(Boolean).join('\n');
      if (noteText) result.push(`Speaker notes: ${noteText}`);
    }
    result.push('');
  }
  return `# Outline\n${outline.join('\n')}\n\n${result.join('\n')}`;
}

function encryptedCompoundFile(input: Buffer): boolean {
  const signature = Buffer.from('d0cf11e0a1b11ae1', 'hex');
  if (input.length < 512 || !input.subarray(0, 8).equals(signature)) return false;
  try {
    const version = input.readUInt16LE(26), shift = input.readUInt16LE(30);
    if (input.readUInt16LE(28) !== 0xfffe || !((version === 3 && shift === 9) || (version === 4 && shift === 12))) return false;
    const sectorSize = 2 ** shift, count = Math.floor(input.length / sectorSize) - 1;
    if (count < 1 || input.length % sectorSize) return false;
    const sector = (id: number): Buffer => {
      if (id >= count) throw new Error('invalid sector');
      return input.subarray((id + 1) * sectorSize, (id + 2) * sectorSize);
    };
    const fatCount = input.readUInt32LE(44), difatCount = input.readUInt32LE(72);
    if (!fatCount || fatCount > count || difatCount > count) return false;
    const fatIds: number[] = [];
    for (let i = 0; i < 109; i++) { const id = input.readUInt32LE(76 + i * 4); if (id !== 0xffffffff) fatIds.push(id); }
    let difat = input.readUInt32LE(68);
    const seenDifat = new Set<number>();
    for (let i = 0; i < difatCount; i++) {
      if (seenDifat.has(difat)) return false;
      seenDifat.add(difat);
      const data = sector(difat);
      for (let j = 0; j < sectorSize / 4 - 1; j++) { const id = data.readUInt32LE(j * 4); if (id !== 0xffffffff) fatIds.push(id); }
      difat = data.readUInt32LE(sectorSize - 4);
    }
    if (fatIds.length !== fatCount || new Set(fatIds).size !== fatCount || difat !== 0xfffffffe) return false;
    const fat = fatIds.map(sector);
    const next = (id: number): number => {
      const index = Math.floor(id / (sectorSize / 4));
      if (index >= fat.length) throw new Error('invalid FAT');
      return fat[index]!.readUInt32LE((id % (sectorSize / 4)) * 4);
    };
    const directories: Buffer[] = [], visited = new Set<number>();
    let id = input.readUInt32LE(48);
    while (id !== 0xfffffffe) {
      if (visited.has(id)) return false;
      visited.add(id); directories.push(sector(id)); id = next(id);
    }
    const directory = Buffer.concat(directories);
    if (directory.length < 128 || directory[66] !== 5) return false;
    const todo = [directory.readUInt32LE(76)], nodes = new Set<number>(), names = new Set<string>();
    while (todo.length) {
      const n = todo.pop()!;
      if (n === 0xffffffff) continue;
      if (nodes.has(n) || n >= directory.length / 128) return false;
      nodes.add(n);
      const entry = directory.subarray(n * 128, n * 128 + 128), length = entry.readUInt16LE(64);
      if (length < 2 || length > 64 || length % 2 || entry.readUInt16LE(length - 2) !== 0) return false;
      if (entry[66] === 2) names.add(entry.subarray(0, length - 2).toString('utf16le'));
      todo.push(entry.readUInt32LE(68), entry.readUInt32LE(72));
    }
    return names.has('EncryptionInfo') && names.has('EncryptedPackage');
  } catch { return false; }
}

export function readPowerPoint(path: string): string {
  const fd = openSync(path, 'r');
  let used = 0;
  const bytes = Buffer.alloc(powerpointLimits.archiveBytes + 1);
  try {
    while (used < bytes.length) {
      const n = readSync(fd, bytes, used, bytes.length - used, used);
      if (!n) break;
      used += n;
    }
  } finally { closeSync(fd); }
  if (used > powerpointLimits.archiveBytes) throw new Error('PowerPoint file exceeds the 10 MB read limit');
  const input = bytes.subarray(0, used);
  if (encryptedCompoundFile(input)) throw new Error('This PowerPoint deck is password-protected, so its contents cannot be read. Please provide a valid password to the owner or attach an unlocked copy.');
  if (input.length < 512 && input.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) {
    throw new Error('Invalid or damaged PowerPoint document: incomplete binary compound file');
  }
  const files = boundedOfficeEntries(input, 'PowerPoint');
  if (!files.has('[Content_Types].xml') || !files.has('ppt/presentation.xml')) throw new Error('Invalid or damaged PowerPoint document');
  const slides = [...files.keys()].filter(name => /^ppt\/slides\/slide[1-9]\d*\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/slide(\d+)/)![1]) - Number(b.match(/slide(\d+)/)![1]));
  if (!slides.length) throw new Error('PowerPoint document has no readable slides');
  const parser = new XMLParser({ preserveOrder: true, trimValues: false, parseTagValue: false });
  const lines: string[] = [];
  let size = 0;
  for (const slide of slides) {
    const xml = files.get(slide)!.toString('utf8');
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('Invalid or damaged PowerPoint slide');
    const walk = (nodes: unknown): void => {
      if (!Array.isArray(nodes)) return;
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        for (const [key, value] of Object.entries(node)) {
          if (key === 'a:t' && Array.isArray(value)) {
            const text = value.map(v => String((v as Record<string, unknown>)['#text'] ?? '')).join('');
            size += Buffer.byteLength(text) + 1;
            if (size > limits.textBytes) throw new Error('PowerPoint file exceeds the 2 MB extracted text limit');
            lines.push(text);
          } else walk(value);
        }
      }
    };
    walk(parser.parse(xml));
  }
  return ['Slide text in file-number order (which may differ from presentation order):', ...lines].join('\n');
}
