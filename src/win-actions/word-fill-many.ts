import { createHash, randomUUID } from 'node:crypto';
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import { renderWord } from './word-fill.js';
import { isApprovedActionContext } from './run.js';

type Input = { template: string; list: string; sheet: string; outputDir: string; pattern: string; approvedHash?: string };
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export default async function fillMany(value: unknown) {
  let completed = 0;
  try {
    const input = value as Input;
    if (!input || ![input.template, input.list, input.sheet, input.outputDir, input.pattern].every(v => typeof v === 'string' && v.length > 0) || extname(input.template).toLowerCase() !== '.docx' || extname(input.list).toLowerCase() !== '.xlsx') throw Error('Provide a Word template, Excel list, sheet, output directory and filename pattern.');
    const template = readFileSync(input.template), list = readFileSync(input.list);
    const book = XLSX.read(list, { type: 'buffer', cellNF: true });
    const sheet = book.Sheets[input.sheet];
    if (!sheet?.['!ref']) throw Error('The list sheet is missing or empty.');
    const range = XLSX.utils.decode_range(sheet['!ref']);
    const cell = (r: number, c: number) => sheet[XLSX.utils.encode_cell({ r, c })];
    const displayed = (r: number, c: number) => { const v = cell(r, c); return v ? XLSX.utils.format_cell(v) : ''; };
    const headers = Array.from({ length: range.e.c - range.s.c + 1 }, (_, i) => displayed(range.s.r, range.s.c + i));
    if (headers.some(h => !h) || new Set(headers).size !== headers.length) throw Error('Column headers must be nonempty and unique.');
    const empty = Object.fromEntries(headers.map(h => [h, '']));
    const missing = renderWord(template, empty).missing;
    const patternNames = [...input.pattern.matchAll(/\{\{([\p{L}\p{N}_\p{M}.-]+)\}\}/gu)].map(m => m[1]!);
    for (const name of patternNames) if (!Object.hasOwn(empty, name) && !missing.includes(name)) missing.push(name);
    if (missing.length) throw Error(`Missing columns: ${missing.join(', ')}`);
    const rows = [] as Record<string, string>[];
    for (let r = range.s.r + 1; r <= range.e.r; r++) rows.push(Object.fromEntries(headers.map((h, i) => [h, displayed(r, range.s.c + i)])));
    const names = new Set<string>();
    let filenameError = '';
    const filenames = rows.map(row => {
      const stem = input.pattern.replace(/\{\{([\p{L}\p{N}_\p{M}.-]+)\}\}/gu, (_, key: string) => row[key]!);
      const name = `${stem}.docx`;
      if (!stem || /[<>:"/\\|?*\x00-\x1f]/.test(stem) || /[. ]$/.test(stem) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem) || basename(name) !== name || names.has(name.toLowerCase())) filenameError = `Invalid or duplicate output filename: ${name}`;
      names.add(name.toLowerCase());
      return name;
    });
    const listHash = hash(Buffer.concat([Buffer.from(JSON.stringify({ sheet: input.sheet, pattern: input.pattern, outputDir: resolve(input.outputDir) })), template, list]));
    const emptyRows = rows.flatMap((row, i) => headers.some(h => !row[h]) ? [i + 2] : []);
    const nameColumn = headers.includes('이름') ? '이름' : headers.includes('name') ? 'name' : headers[0]!;
    const counts = new Map<string, number>();
    rows.forEach(row => counts.set(row[nameColumn]!, (counts.get(row[nameColumn]!) ?? 0) + 1));
    const duplicates = [...counts].filter(([name, count]) => name && count > 1).map(([name]) => name);
    const text = (row: Record<string, string>) => {
      const archive = XLSX.CFB.read(renderWord(template, row).bytes, { type: 'buffer' });
      return archive.FullPaths.flatMap((path: string, i: number) => /\/word\/(document|header\d+|footer\d+)\.xml$/.test(path) ? [Buffer.from(archive.FileIndex[i]?.content ?? []).toString().replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')] : []).join('\n');
    };
    const longest = rows.reduce((best, row, i) => Object.values(row).join('').length > Object.values(rows[best] ?? {}).join('').length ? i : best, 0);
    const gap = emptyRows.length ? emptyRows[0]! - 2 : 0;
    const examples = rows.length ? [0, longest, gap].map(i => ({ row: i + 2, text: text(rows[i]!) })) : [];
    const plan = { listHash, count: rows.length, examples, emptyRows, duplicates, filenameError: filenameError || null };
    if (!input.approvedHash) return { ok: true, result: { phase: 'plan', ...plan } };
    if (input.approvedHash !== listHash) throw Error('The list or generation settings changed after approval; review the new plan.');
    if (filenameError) throw Error(filenameError);
    if (!isApprovedActionContext(value)) throw Error('Approval is required for this list.');
    for (let i = 0; i < rows.length; i++) {
      const rendered = renderWord(template, rows[i]!);
      if (rendered.missing.length) throw Error(`Missing columns: ${rendered.missing.join(', ')}`);
      const destination = join(input.outputDir, filenames[i]!);
      try {
        const existing = readFileSync(destination);
        if (!existing.equals(rendered.bytes)) throw Error(`Existing output differs: ${filenames[i]}`);
        completed++;
        continue;
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      const temporary = join(input.outputDir, `.word-fill-${randomUUID()}.tmp`);
      try {
        writeFileSync(temporary, rendered.bytes, { flag: 'wx', mode: 0o600 });
        try { linkSync(temporary, destination); }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || !readFileSync(destination).equals(rendered.bytes)) throw e;
        }
        completed++;
      } finally { try { unlinkSync(temporary); } catch {} }
    }
    return { ok: true, result: { phase: 'complete', listHash, completed, files: filenames } };
  } catch (e) {
    return { ok: false, error: { code: 'WORD_FILL_MANY_FAILED', message: e instanceof Error ? e.message : String(e) }, result: { completed } };
  }
}
if (import.meta.main) {
  try { console.log(JSON.stringify(await fillMany(JSON.parse(await Bun.stdin.text())))); }
  catch (e) { console.log(JSON.stringify({ ok: false, error: { code: 'INVALID_JSON', message: String(e) } })); }
}
