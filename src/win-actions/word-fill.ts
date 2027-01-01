import { readFileSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import * as XLSX from 'xlsx';

import { preserveZip } from './ooxml.js';

function fillControls(xml: string, values: Record<string, string>, missing: Set<string>, used: Set<string>): string {
  return xml.replace(/<w:sdt(?=[\s>])[^>]*>(?:(?!<w:sdt(?=[\s>]))[\s\S])*?<\/w:sdt\s*>/g, control => {
    const properties = control.match(/<w:sdtPr(?=[\s>])[^>]*>[\s\S]*?<\/w:sdtPr\s*>/);
    const tag = properties?.[0].match(/<w:tag\s+[^>]*w:val=["']([\p{L}\p{N}_\p{M}.-]+)["'][^>]*\/?\s*>/u);
    if (!tag) return control;
    const name = tag[1]!;
    if (!Object.hasOwn(values, name)) { missing.add(name); return control; }
    const content = control.match(/<w:sdtContent(?=[\s>])[^>]*>[\s\S]*?<\/w:sdtContent\s*>/);
    if (!content || !/<w:t(?:\s[^>]*)?>[^<]*<\/w:t\s*>/.test(content[0])) return control;
    used.add(name);
    const replacement = values[name]!.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    let first = true;
    const updated = content[0].replace(/(<w:t(?:\s[^>]*)?>)[^<]*(<\/w:t\s*>)/g, (_all, start: string, end: string) => {
      const text = first ? replacement : '';
      first = false;
      return start + text + end;
    });
    return control.slice(0, content.index) + updated + control.slice(content.index! + content[0].length);
  });
}

function fillParagraphs(xml: string, values: Record<string, string>, missing: Set<string>, used: Set<string>): string {
  type TextNode = { start: number; end: number; text: string };
  const paragraphs: TextNode[][] = [], stack: TextNode[][] = [];
  const token = /<w:p(?=[\s>])[^>]*>|<\/w:p\s*>|<w:t(?:\s[^>]*)?>([^<]*)<\/w:t\s*>/g;
  for (const match of xml.matchAll(token)) {
    if (match[0].startsWith('</w:p')) { stack.pop(); continue; }
    if (match[0].startsWith('<w:p')) { const nodes: TextNode[] = []; paragraphs.push(nodes); stack.push(nodes); continue; }
    if (!stack.length) continue;
    const start = match.index! + match[0].indexOf('>') + 1;
    stack[stack.length - 1]!.push({ start, end: start + match[1]!.length, text: match[1]! });
  }
  const edits: { start: number; end: number; text: string }[] = [];
  for (const nodes of paragraphs) {
    const joined = nodes.map(node => node.text).join('');
    for (const match of joined.matchAll(/\{\{(#?items|[\p{L}\p{N}_\p{M}.-]+)\}\}/gu)) {
      const name = match[1]!;
      if (!Object.hasOwn(values, name)) { missing.add(name); continue; }
      used.add(name);
      const replacement = values[name]!.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const from = match.index!, to = from + match[0].length;
      let offset = 0, first = true;
      for (const node of nodes) {
        const start = Math.max(from - offset, 0), end = Math.min(to - offset, node.text.length);
        if (start < end) { edits.push({ start: node.start + start, end: node.start + end, text: first ? replacement : '' }); first = false; }
        offset += node.text.length;
      }
    }
  }
  for (const edit of edits.sort((a, b) => b.start - a.start)) xml = xml.slice(0, edit.start) + edit.text + xml.slice(edit.end);
  return xml;
}

function fillRows(xml: string, items: Record<string, string>[] | undefined, values: Record<string, string>, missing: Set<string>, used: Set<string>): string {
  const fill = (part: string, local: Record<string, string>, localUsed: Set<string>) => fillControls(fillParagraphs(part, local, missing, localUsed), local, missing, localUsed);
  let output = '', offset = 0;
  for (const match of xml.matchAll(/<w:tr(?=[\s>])[^>]*>[\s\S]*?<\/w:tr\s*>/g)) {
    const row = match[0], marker = new Set<string>();
    fillParagraphs(row, {}, marker, new Set());
    if (!marker.has('#items') || items === undefined) continue;
    output += fill(xml.slice(offset, match.index), values, used);
    for (const item of items) {
      const localUsed = new Set<string>();
      output += fill(row, { ...values, ...item, '#items': '' }, localUsed);
      for (const name of localUsed) if (name !== '#items' && !Object.hasOwn(item, name)) used.add(name);
    }
    offset = match.index! + row.length;
  }
  return output + fill(xml.slice(offset), values, used);
}

export function renderWord(original: Buffer, values: Record<string, string>, rows?: Record<string, string>[]) {
    const input = { values, rows };
    const archive = XLSX.CFB.read(original, { type: 'buffer' });
    const document = archive.FileIndex[archive.FullPaths.indexOf('Root Entry/word/document.xml')];
    if (!document?.content) throw Error('Invalid .docx template');
    const missing = new Set<string>(), used = new Set<string>(), changed = new Set<string>();
    for (let i = 0; i < archive.FullPaths.length; i++) {
      if (!/\/word\/(document|header\d+|footer\d+)\.xml$/.test(archive.FullPaths[i]!)) continue;
      const entry = archive.FileIndex[i]!;
      if (!entry.content) continue;
      const before = Buffer.from(entry.content).toString('utf8');
      const xml = fillRows(before, input.rows, input.values, missing, used);
      if (xml === before) continue;
      changed.add(archive.FullPaths[i]!.replace(/^Root Entry\//, ''));
      entry.content = Buffer.from(xml);
      entry.size = entry.content.length;
    }
    const bytes = XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer;
    return { bytes: changed.size ? preserveZip(original, bytes, changed) : original, missing: [...missing], unused: Object.keys(input.values).filter(k => !used.has(k)) };
}

export default function fillWord(value: unknown) {
  try {
    const input = value as { template: string; file: string; values: Record<string, string>; rows?: Record<string, string>[] };
    if (!input || typeof input.template !== 'string' || extname(input.template).toLowerCase() !== '.docx') throw Error('Template must be a .docx file; legacy .doc files are not supported');
    if (typeof input.file !== 'string' || extname(input.file).toLowerCase() !== '.docx' || resolve(input.file) === resolve(input.template)) throw Error('Output must be a new .docx file');
    if (!input.values || typeof input.values !== 'object' || Array.isArray(input.values) || Object.values(input.values).some(v => typeof v !== 'string')) throw Error('Values must be text');
    if (input.rows !== undefined && (!Array.isArray(input.rows) || input.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) || Object.values(row).some(v => typeof v !== 'string')))) throw Error('Rows must contain text values');
    const rendered = renderWord(readFileSync(input.template), input.values, input.rows);
    writeFileSync(input.file, rendered.bytes, { flag: 'wx' });
    return { ok: true, result: { file: input.file, missing: rendered.missing, unused: rendered.unused } };
  } catch (error) {
    return { ok: false, error: { code: 'WORD_FILL_FAILED', message: error instanceof Error ? error.message : String(error) } };
  }
}
if (import.meta.main) {
  try { console.log(JSON.stringify(fillWord(JSON.parse(await Bun.stdin.text())))); }
  catch (error) { console.log(JSON.stringify({ ok: false, error: { code: 'INVALID_JSON', message: String(error) } })); }
}
