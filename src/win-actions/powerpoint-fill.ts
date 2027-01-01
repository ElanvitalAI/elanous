import { readFileSync, writeFileSync } from 'node:fs';
import { extname, resolve, posix } from 'node:path';
import * as XLSX from 'xlsx';
import { preserveZip } from './ooxml.js';

// Replace text within each DrawingML paragraph, retaining the first run's properties.
function fillText(xml: string, values: Record<string, string>, missing: Set<string>): string {
  return xml.replace(/<a:p(?=[\s>])[^>]*>[\s\S]*?<\/a:p\s*>/g, paragraph => {
    const nodes = [...paragraph.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t\s*>/g)].map(match => ({
      start: match.index! + match[0].indexOf('>') + 1, text: match[1]!,
    }));
    const text = nodes.map(node => node.text).join('');
    const edits: { start: number; end: number; text: string }[] = [];
    for (const match of text.matchAll(/\{\{(#?rows|[\w.-]+)\}\}/g)) {
      const name = match[1]!;
      if (!Object.hasOwn(values, name)) { missing.add(name); continue; }
      const replacement = values[name]!.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      let offset = 0, first = true;
      for (const node of nodes) {
        const start = Math.max(match.index! - offset, 0), end = Math.min(match.index! + match[0].length - offset, node.text.length);
        if (start < end) { edits.push({ start: node.start + start, end: node.start + end, text: first ? replacement : '' }); first = false; }
        offset += node.text.length;
      }
    }
    for (const edit of edits.sort((a, b) => b.start - a.start)) paragraph = paragraph.slice(0, edit.start) + edit.text + paragraph.slice(edit.end);
    return paragraph;
  });
}

function fillTables(xml: string, values: Record<string, string>, rows: Record<string, string>[] | undefined, missing: Set<string>, slideHeight: number | undefined): { xml: string; overflow: boolean } {
  let overflow = false;
  xml = xml.replace(/<p:graphicFrame(?=[\s>])[^>]*>[\s\S]*?<\/p:graphicFrame\s*>/g, frame => {
    if (!/<a:tbl(?=[\s>])/.test(frame)) return frame;
    let expanded = false;
    frame = frame.replace(/<a:tr(?=[\s>])[^>]*>[\s\S]*?<\/a:tr\s*>/g, row => {
      const marker = new Set<string>();
      fillText(row, {}, marker);
      if (!marker.has('#rows') || rows === undefined) return row;
      expanded = true;
      return rows.map(item => fillText(row, { ...values, ...item, '#rows': '' }, missing)).join('');
    });
    if (expanded) {
      const transform = frame.match(/<p:xfrm(?=[\s>])[^>]*>[\s\S]*?<\/p:xfrm\s*>/);
      const y = transform?.[0].match(/<a:off\b[^>]*\by=["'](\d+)["']/)?.[1];
      const heights = [...frame.matchAll(/<a:tr\b[^>]*\bh=["'](\d+)["']/g)].map(m => Number(m[1]));
      const count = [...frame.matchAll(/<a:tr(?=[\s>])/g)].length;
      if (!count) throw Error('Repeating rows cannot leave a table empty');
      if (y === undefined || slideHeight === undefined || heights.length !== count || !transform) throw Error('Cannot determine table overflow from template geometry');
      const height = heights.reduce((sum, value) => sum + value, 0);
      overflow ||= Number(y) + height > slideHeight;
      const updated = transform[0].replace(/(<a:ext\b[^>]*\bcy=["'])\d+(["'])/, `$1${height}$2`);
      if (!/<a:ext\b[^>]*\bcy=["']\d+["']/.test(transform[0])) throw Error('Cannot resize table frame');
      frame = frame.slice(0, transform.index) + updated + frame.slice(transform.index! + transform[0].length);
    }
    return frame;
  });
  return { xml: fillText(xml, values, missing), overflow };
}

export default function fillPowerpoint(value: unknown) {
  try {
    const input = value as { template: string; file: string; values: Record<string, string>; rows?: Record<string, string>[]; logo?: unknown };
    if (!input || typeof input.template !== 'string' || extname(input.template).toLowerCase() !== '.pptx') throw Error('Template must be a .pptx file');
    if (typeof input.file !== 'string' || extname(input.file).toLowerCase() !== '.pptx' || resolve(input.file) === resolve(input.template)) throw Error('Output must be a new .pptx file');
    if (!input.values || typeof input.values !== 'object' || Array.isArray(input.values) || Object.values(input.values).some(v => typeof v !== 'string')) throw Error('Values must be text');
    if (input.rows !== undefined && (!Array.isArray(input.rows) || input.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) || Object.values(row).some(v => typeof v !== 'string')))) throw Error('Rows must contain text values');
    if (input.logo !== undefined) throw Error('Picture replacement is not supported yet');
    const original = readFileSync(input.template);
    const archive = XLSX.CFB.read(original, { type: 'buffer' });
    const paths: string[] = archive.FullPaths;
    if (!paths.includes('Root Entry/ppt/presentation.xml')) throw Error('Invalid .pptx template');
    const content = (path: string) => {
      const entry = archive.FileIndex[paths.indexOf('Root Entry/' + path)];
      return entry?.content ? Buffer.from(entry.content).toString('utf8') : undefined;
    };
    const presentation = content('ppt/presentation.xml')!;
    const slideHeightText = presentation.match(/<p:sldSz\b[^>]*\bcy=["'](\d+)["']/)?.[1];
    const slideHeight = slideHeightText === undefined ? undefined : Number(slideHeightText);
    const missing: { slide: number; name: string }[] = [], unchanged: number[] = [], overflow: number[] = [], charts: { slide: number; name: string }[] = [], changed = new Set<string>();
    const referencedNotes = new Set<string>();
    const update = (path: string, after: string) => {
      const entry = archive.FileIndex[paths.indexOf('Root Entry/' + path)]!;
      changed.add(path); entry.content = Buffer.from(after); entry.size = entry.content.length;
    };
    for (let i = 0; i < paths.length; i++) {
      const slide = paths[i]!.match(/^Root Entry\/ppt\/slides\/slide(\d+)\.xml$/);
      if (!slide) continue;
      const number = Number(slide[1]), path = `ppt/slides/slide${number}.xml`;
      const before = content(path)!;
      const absent = new Set<string>();
      for (const picture of before.matchAll(/<p:pic(?=[\s>])[^>]*>[\s\S]*?<\/p:pic\s*>/g)) {
        if (/\bdescr=["']\{\{logo\}\}["']/.test(picture[0])) {
          if (Object.hasOwn(input.values, 'logo')) throw Error('Picture replacement is not supported yet');
          absent.add('logo');
        }
      }
      for (const frame of before.matchAll(/<p:graphicFrame(?=[\s>])[^>]*>[\s\S]*?<\/p:graphicFrame\s*>/g)) {
        if (!/<c:chart(?=[\s/>])/.test(frame[0])) continue;
        const name = frame[0].match(/<p:cNvPr\b[^>]*\bname=["']([^"']+)["']/)?.[1];
        if (!name) throw Error('Cannot identify chart name');
        charts.push({ slide: number, name });
      }
      const filled = fillTables(before, input.values, input.rows, absent, slideHeight);
      let didChange = filled.xml !== before;
      if (didChange) update(path, filled.xml);
      if (filled.overflow) overflow.push(number);
      const rels = content(`ppt/slides/_rels/slide${number}.xml.rels`) ?? '';
      for (const rel of rels.matchAll(/<Relationship\b[^>]*\/?\s*>/g)) {
        if (!/\bType=["'][^"']*\/notesSlide["']/.test(rel[0])) continue;
        const target = rel[0].match(/\bTarget=["']([^"']+)["']/)?.[1];
        if (!target || /\bTargetMode=["']External["']/.test(rel[0])) throw Error('Invalid notes relationship');
        const notePath = target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join('ppt/slides', target));
        if (!/^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(notePath) || referencedNotes.has(notePath)) throw Error('Invalid or shared notes slide');
        referencedNotes.add(notePath);
        const note = content(notePath);
        if (note === undefined) throw Error('Missing notes slide');
        const after = fillText(note, input.values, absent);
        if (after !== note) { update(notePath, after); didChange = true; }
      }
      for (const name of absent) missing.push({ slide: number, name });
      if (!didChange) unchanged.push(number);
    }
    if (paths.some(path => /^Root Entry\/ppt\/notesSlides\/notesSlide\d+\.xml$/.test(path) && !referencedNotes.has(path.replace(/^Root Entry\//, '')))) throw Error('Unlinked notes slide');
    const bytes = changed.size ? preserveZip(original, XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer, changed) : original;
    writeFileSync(input.file, bytes, { flag: 'wx' });
    return { ok: true, result: { file: input.file, missing, unchanged, overflow, charts } };
  } catch (error) {
    return { ok: false, error: { code: 'POWERPOINT_FILL_FAILED', message: error instanceof Error ? error.message : String(error) } };
  }
}
if (import.meta.main) {
  try { console.log(JSON.stringify(fillPowerpoint(JSON.parse(await Bun.stdin.text())))); }
  catch (error) { console.log(JSON.stringify({ ok: false, error: { code: 'INVALID_JSON', message: String(error) } })); }
}
