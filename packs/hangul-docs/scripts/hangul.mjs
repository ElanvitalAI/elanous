#!/usr/bin/env node
// hangul-docs — read and write Korean Hangul documents (HWP · HWPX) for Elanous agents.
//
// A thin, JSON-in/JSON-out command wrapper. All document work is done by the npm package
// `kordoc` (MIT · chrisryugj/kordoc) and, only for writing binary .hwp, `@rhwp/core`
// (MIT · edwardkim/rhwp, WASM). Neither is copied into this pack: both are installed at
// pinned versions into a per-user cache on first use. See THIRD_PARTY_NOTICES.md.
//
// Every command prints exactly one JSON object on stdout: {"ok":true,...} or {"ok":false,"error":"..."}.
// Exit code 0 on success, 1 on a usage/document error, 2 when a dependency could not be installed.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PINNED = Object.freeze({ kordoc: '4.25.41', rhwp: '0.9.1' });

const PRESETS = ['official', 'report', 'plan', 'notice', 'minutes', 'gaejosik', 'ministry', 'bangchim', 'press'];

class UsageError extends Error {}
class DependencyError extends Error {}

// ── dependencies ────────────────────────────────────────────────────────────

function depsDir() {
  const explicit = process.env.HANGUL_DOCS_DEPS_DIR?.trim();
  if (explicit) return resolve(explicit);
  const cache = process.env.XDG_CACHE_HOME?.trim() || join(homedir(), '.cache');
  return join(cache, 'elanous', 'hangul-docs', `kordoc-${PINNED.kordoc}`);
}

function installedVersion(dir, name) {
  const file = join(dir, 'node_modules', ...name.split('/'), 'package.json');
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')).version ?? null; } catch { return null; }
}

/** Install the pinned packages into the cache directory if they are not there yet. */
function ensureDeps({ hwpWriter = false } = {}) {
  const dir = depsDir();
  const want = { kordoc: PINNED.kordoc, ...(hwpWriter ? { '@rhwp/core': PINNED.rhwp } : {}) };
  const missing = Object.entries(want).filter(([name, version]) => installedVersion(dir, name) !== version);
  if (missing.length === 0) return dir;
  if (process.env.HANGUL_DOCS_NO_INSTALL === '1') {
    throw new DependencyError(`missing ${missing.map(([n, v]) => `${n}@${v}`).join(', ')} in ${dir} (HANGUL_DOCS_NO_INSTALL=1)`);
  }
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, 'package.json');
  const current = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : {};
  const dependencies = { ...(current.dependencies ?? {}), kordoc: PINNED.kordoc };
  if (hwpWriter || current.dependencies?.['@rhwp/core']) dependencies['@rhwp/core'] = PINNED.rhwp;
  writeFileSync(manifest, JSON.stringify({ name: 'hangul-docs-deps', private: true, dependencies }, null, 2) + '\n');
  // Optional dependencies of kordoc (OCR models, image conversion) are not needed for HWP/HWPX work.
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, ['install', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new DependencyError(`npm install failed in ${dir}: ${(result.stderr || result.stdout || String(result.error ?? '')).trim().slice(-600)}`);
  }
  for (const [name, version] of Object.entries(want)) {
    if (installedVersion(dir, name) !== version) throw new DependencyError(`${name}@${version} not found after install in ${dir}`);
  }
  return dir;
}

let kordocModule;
async function kordoc(options) {
  const dir = ensureDeps(options);
  if (!kordocModule) {
    const pkg = JSON.parse(readFileSync(join(dir, 'node_modules', 'kordoc', 'package.json'), 'utf8'));
    const entry = pkg.exports?.['.']?.import ?? pkg.module ?? pkg.main;
    kordocModule = await import(pathToFileURL(join(dir, 'node_modules', 'kordoc', entry)).href);
  }
  return kordocModule;
}

// ── helpers ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-o') { flags.output = argv[++i]; continue; }
    if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split(/=(.*)/s, 2);
      if (inline !== undefined) flags[key] = inline;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[key] = argv[++i];
      else flags[key] = true;
      continue;
    }
    positional.push(arg);
  }
  return { positional, flags };
}

function readInput(path) {
  if (!path) throw new UsageError('missing input file');
  const full = resolve(path);
  if (!existsSync(full)) throw new UsageError(`input not found: ${path}`);
  const buffer = readFileSync(full);
  return { full, buffer, arrayBuffer: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) };
}

/** Write bytes without ever replacing the input or an existing file. */
function writeOutput(path, bytes, inputs = []) {
  if (!path) throw new UsageError('missing -o <output>');
  const full = resolve(path);
  if (inputs.some((input) => input && resolve(input) === full)) throw new UsageError('output must differ from the input');
  if (existsSync(full)) throw new UsageError(`output already exists: ${path} (choose a new name)`);
  mkdirSync(dirname(full), { recursive: true });
  const temp = `${full}.partial-${process.pid}`;
  writeFileSync(temp, bytes);
  renameSync(temp, full);
  return full;
}

function sniff(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'hwp';
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('latin1') === 'PK\x03\x04') return 'zip';
  if (buffer.subarray(0, 64).toString('latin1').includes('HWP Document File V3')) return 'hwp3';
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return 'unknown';
}

function extensionWarning(path, detected) {
  const ext = extname(path).toLowerCase();
  if (ext === '.hwpx' && detected === 'hwp') return 'file is named .hwpx but is a binary HWP 5 document; read as HWP';
  if (ext === '.hwp' && detected === 'zip') return 'file is named .hwp but is a ZIP (HWPX) document; read as HWPX';
  return undefined;
}

function csvCell(text) {
  const value = String(text ?? '');
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Expand an IR table into a dense grid: merged text sits in the top-left cell, covered cells are "". */
function tableGrid(table) {
  const rows = Math.max(table.rows ?? 0, table.cells?.length ?? 0);
  const cols = Math.max(table.cols ?? 0, ...(table.cells ?? []).map((row) => row.length));
  const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => null));
  const merges = [];
  (table.cells ?? []).forEach((row, r) => {
    let c = 0;
    for (const cell of row) {
      if (!cell) { c++; continue; }
      while (c < cols && grid[r][c] !== null) c++;
      if (c >= cols) break;
      const rowSpan = Math.max(1, cell.rowSpan ?? 1);
      const colSpan = Math.max(1, cell.colSpan ?? 1);
      for (let dr = 0; dr < rowSpan && r + dr < rows; dr++) {
        for (let dc = 0; dc < colSpan && c + dc < cols; dc++) grid[r + dr][c + dc] = dr === 0 && dc === 0 ? (cell.text ?? '') : '';
      }
      if (rowSpan > 1 || colSpan > 1) merges.push({ row: r, col: c, rowSpan, colSpan });
      c += colSpan;
    }
  });
  const cells = grid.map((row) => row.map((value) => value ?? ''));
  return { rows, cols, cells, merges };
}

function collectTables(blocks, out = [], depth = 0) {
  for (const block of blocks ?? []) {
    if (block?.type === 'table' && block.table) {
      out.push({ depth, table: block.table, page: block.pageNumber });
      for (const row of block.table.cells ?? []) for (const cell of row) if (cell?.blocks) collectTables(cell.blocks, out, depth + 1);
    }
  }
  return out;
}

function presetOf(value) {
  if (value === undefined || value === true) return 'report';
  const aliases = { 기안문: 'official', 보고서: 'report', 계획서: 'plan', 통지: 'notice', 회의록: 'minutes', 개조식: 'gaejosik', 업무보고: 'ministry', 서울방침: 'bangchim', 보도자료: 'press', letter: 'official', 'official-letter': 'official' };
  const preset = aliases[value] ?? value;
  if (!PRESETS.includes(preset)) throw new UsageError(`unknown preset '${value}' (use one of: ${PRESETS.join(', ')})`);
  return preset;
}

/** JSON document → Markdown. Accepts {markdown} or {title, blocks:[{heading,level}|{paragraph}|{list}|{table:{header,rows}}]}. */
export function jsonToMarkdown(doc) {
  if (!doc || typeof doc !== 'object') throw new UsageError('JSON input must be an object');
  if (typeof doc.markdown === 'string') return doc.markdown;
  const lines = [];
  if (doc.title) lines.push(`# ${doc.title}`, '');
  const cell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  for (const block of doc.blocks ?? []) {
    if (typeof block === 'string') { lines.push(block, ''); continue; }
    if (block.heading !== undefined) { lines.push(`${'#'.repeat(Math.min(6, Math.max(1, block.level ?? 2)))} ${block.heading}`, ''); continue; }
    if (block.paragraph !== undefined) { lines.push(String(block.paragraph), ''); continue; }
    if (Array.isArray(block.list)) { for (const item of block.list) lines.push(`${block.ordered ? '1.' : '-'} ${item}`); lines.push(''); continue; }
    if (block.table) {
      const header = block.table.header ?? block.table.rows?.[0] ?? [];
      const rows = block.table.header ? block.table.rows ?? [] : (block.table.rows ?? []).slice(1);
      if (header.length === 0) continue;
      lines.push(`| ${header.map(cell).join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`);
      for (const row of rows) lines.push(`| ${header.map((_, i) => cell(row[i])).join(' | ')} |`);
      lines.push('');
      continue;
    }
    throw new UsageError(`unsupported block: ${JSON.stringify(block).slice(0, 80)}`);
  }
  if (lines.length === 0) throw new UsageError('JSON input has no markdown, title or blocks');
  return lines.join('\n');
}

async function summarize(k, bytes) {
  const parsed = await k.parse(Buffer.from(bytes), { ocr: false });
  if (!parsed.success) return { readable: false, error: parsed.error };
  return {
    readable: true,
    tables: collectTables(parsed.blocks).filter((t) => t.depth === 0).length,
    headings: parsed.blocks.filter((b) => b.type === 'heading').length,
    characters: parsed.markdown.length,
  };
}

// ── commands ───────────────────────────────────────────────────────────────

async function cmdRead({ positional, flags }) {
  const input = readInput(positional[0]);
  const detected = sniff(input.buffer);
  if (detected === 'pdf' && !flags['allow-other']) throw new UsageError('input is a PDF; pass --allow-other to read non-Hangul formats');
  const k = await kordoc();
  const parsed = await k.parse(input.buffer, { ocr: false, ...(flags.pages ? { pages: String(flags.pages) } : {}) });
  if (!parsed.success) throw new UsageError(`could not read ${basename(input.full)}: ${parsed.error}${parsed.code ? ` (${parsed.code})` : ''}`);
  const tables = collectTables(parsed.blocks).map((entry, index) => {
    const grid = tableGrid(entry.table);
    return { index, nested: entry.depth > 0, page: entry.page, ...grid, csv: grid.cells.map((row) => row.map(csvCell).join(',')).join('\n') };
  });
  const warnings = [extensionWarning(input.full, detected), ...(parsed.warnings ?? []).map((w) => w.message ?? w.code ?? String(w))].filter(Boolean);
  const result = {
    ok: true,
    command: 'read',
    input: input.full,
    format: detected === 'zip' ? 'hwpx' : detected,
    metadata: parsed.metadata ?? {},
    markdown: parsed.markdown,
    tables: tables.map(({ csv, ...rest }) => (flags['tables'] === 'csv' ? { index: rest.index, nested: rest.nested, csv } : flags['tables'] === 'none' ? { index: rest.index, rows: rest.rows, cols: rest.cols } : { ...rest, csv })),
    images: (parsed.images ?? []).map((image) => ({ filename: image.filename, mimeType: image.mimeType, bytes: image.data.length })),
    warnings,
  };
  if (flags['out-dir']) {
    const outDir = resolve(String(flags['out-dir']));
    mkdirSync(join(outDir, 'tables'), { recursive: true });
    const stem = basename(input.full, extname(input.full));
    const written = [];
    const put = (path, data) => { writeFileSync(path, data); written.push(path); };
    put(join(outDir, `${stem}.md`), parsed.markdown);
    put(join(outDir, `${stem}.tables.json`), JSON.stringify(tables.map(({ csv, ...rest }) => rest), null, 2));
    tables.forEach((t) => put(join(outDir, 'tables', `${stem}-table-${String(t.index + 1).padStart(2, '0')}.csv`), '﻿' + t.csv + '\n'));
    // The markdown references images as images/<input file name>/<filename>.
    for (const image of parsed.images ?? []) {
      const dir = join(outDir, 'images', basename(input.full));
      mkdirSync(dir, { recursive: true });
      put(join(dir, image.filename), image.data);
    }
    result.files = written;
  }
  return result;
}

async function cmdCreate({ positional, flags }) {
  const inputPath = positional[0];
  if (!inputPath) throw new UsageError('usage: create <input.md|input.json|-> -o <out.hwpx|out.hwp> [--preset report]');
  const raw = inputPath === '-' ? readFileSync(0, 'utf8') : readInput(inputPath).buffer.toString('utf8');
  const isJson = inputPath.toLowerCase().endsWith('.json') || (inputPath === '-' && raw.trimStart().startsWith('{'));
  const doc = isJson ? JSON.parse(raw) : {};
  const markdown = isJson ? jsonToMarkdown(doc) : raw;
  const output = flags.output ?? doc.output;
  if (!output) throw new UsageError('missing -o <out.hwpx|out.hwp>');
  const toHwp = String(output).toLowerCase().endsWith('.hwp');
  if (!toHwp && !String(output).toLowerCase().endsWith('.hwpx')) throw new UsageError('output must end in .hwpx or .hwp');
  const preset = presetOf(flags.preset ?? doc.preset);
  const gongmun = { preset };
  const font = flags.font ?? doc.font;
  if (font) { if (!['myeongjo', 'gothic'].includes(font)) throw new UsageError("font must be 'myeongjo' or 'gothic'"); gongmun.bodyFont = font; }
  if (flags.pt ?? doc.pt) gongmun.bodyPt = Number(flags.pt ?? doc.pt);
  const org = flags.org ?? doc.org; const date = flags.date ?? doc.date;
  const coverDetails = { ...(org ? { org: String(org) } : {}), ...(date ? { date: String(date) } : {}) };
  // A cover page is on by default for the gaejosik and ministry presets; --cover forces it elsewhere.
  if (flags['no-cover'] || doc.cover === false) gongmun.cover = false;
  else if (flags.cover || doc.cover === true) gongmun.cover = Object.keys(coverDetails).length ? coverDetails : true;
  else if (Object.keys(coverDetails).length && ['gaejosik', 'ministry'].includes(preset)) gongmun.cover = coverDetails;
  if (flags['page-numbers']) gongmun.pageNumbers = true;
  if (flags.toc || doc.toc === true) gongmun.toc = true;
  if (flags['no-toc'] || doc.toc === false) gongmun.toc = false;
  const approval = flags.approval ?? doc.approval;
  if (approval) gongmun.approval = Array.isArray(approval) ? approval : String(approval).split(',').map((s) => s.trim()).filter(Boolean);
  const k = await kordoc({ hwpWriter: toHwp });
  const warnings = [];
  const hwpx = new Uint8Array(await k.markdownToHwpx(markdown, { gongmun, warnings }));
  const validation = await k.validateHwpx(hwpx);
  if (!validation.ok) throw new UsageError(`generated HWPX failed validation: ${JSON.stringify(validation.issues).slice(0, 400)}`);
  const bytes = toHwp ? await k.hwpxToHwp(hwpx, { warnings }) : hwpx;
  const written = writeOutput(String(output), bytes, [inputPath === '-' ? undefined : inputPath]);
  return { ok: true, command: 'create', output: written, format: toHwp ? 'hwp' : 'hwpx', preset, bytes: bytes.length, check: await summarize(k, bytes), warnings };
}

async function cmdFields({ positional }) {
  const input = readInput(positional[0]);
  const k = await kordoc();
  let hwpx = sniff(input.buffer) === 'zip' ? input.arrayBuffer : null;
  if (!hwpx && sniff(input.buffer) === 'hwp') hwpx = (await k.hwpToHwpx(new Uint8Array(input.buffer))).buffer;
  const parsed = await k.parse(input.buffer, { ocr: false });
  if (!parsed.success) throw new UsageError(`could not read ${basename(input.full)}: ${parsed.error}`);
  const schema = k.extractFormSchema(parsed.blocks);
  const clickHere = hwpx ? await k.extractClickHereFields(hwpx) : [];
  const placeholders = [...new Set([...parsed.markdown.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]))];
  return {
    ok: true, command: 'fields', input: input.full, confidence: schema.confidence,
    fields: (schema.fields ?? []).map((f) => ({ label: f.label, value: f.value, type: f.type, required: f.required, empty: f.empty })),
    clickHere: clickHere.map((f) => ({ name: f.name, placeholder: f.placeholder, value: f.value })),
    placeholders,
  };
}

async function cmdFill({ positional, flags }) {
  const input = readInput(positional[0]);
  if (!flags.fields) throw new UsageError('missing --fields <fields.json> (a JSON object of label → value)');
  const fieldsPath = resolve(String(flags.fields));
  if (!existsSync(fieldsPath)) throw new UsageError(`fields file not found: ${flags.fields}`);
  const values = JSON.parse(readFileSync(fieldsPath, 'utf8'));
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new UsageError('fields JSON must be an object');
  const output = String(flags.output ?? '');
  const lower = output.toLowerCase();
  const toHwp = lower.endsWith('.hwp');
  if (!toHwp && !lower.endsWith('.hwpx') && !lower.endsWith('.md')) throw new UsageError('output must end in .hwpx, .hwp or .md');
  const k = await kordoc({ hwpWriter: toHwp });
  const detected = sniff(input.buffer);
  let source = input.arrayBuffer;
  let convertedFrom;
  if (detected === 'hwp' && !lower.endsWith('.md')) {
    // Preserve-format filling works on HWPX: convert the binary form first, keeping its layout.
    const converted = await k.hwpToHwpx(new Uint8Array(input.buffer));
    source = converted.buffer.slice(converted.byteOffset, converted.byteOffset + converted.byteLength);
    convertedFrom = 'hwp';
  } else if (detected !== 'zip' && !lower.endsWith('.md')) {
    throw new UsageError(`cannot fill ${detected} input into a Hangul document`);
  }
  // kordoc matches label cells, click-here fields and {{name}} markers; the guard re-runs without ambiguous keys.
  const run = async (vals) => {
    const filled = await k.fillForm(source.slice(0), vals, lower.endsWith('.md') ? 'markdown' : 'hwpx-preserve');
    return { ...filled, filled: filled.fill?.filled ?? [] };
  };
  const result = flags['require-unique'] ? await k.fillWithUniqueGuard(values, (vals) => run(vals)) : await run(values);
  if ((result.fill?.filled ?? []).length === 0) {
    if (result.rejected?.length) throw new UsageError(`nothing filled; refused because each matches more than one place (--require-unique): ${result.rejected.join(', ')}`);
    throw new UsageError(`no field matched; unmatched:${(result.fill?.unmatched ?? []).join(', ')} — run 'fields' to see the form's labels`);
  }
  let bytes;
  if (lower.endsWith('.md')) bytes = Buffer.from(String(result.output), 'utf8');
  else {
    const filled = new Uint8Array(result.output);
    bytes = toHwp ? await k.hwpxToHwp(filled) : filled;
  }
  const written = writeOutput(output, bytes, [input.full]);
  return {
    ok: true, command: 'fill', input: input.full, output: written, ...(convertedFrom ? { convertedFrom } : {}),
    filled: (result.fill?.filled ?? []).map((f) => ({ label: f.label, value: f.value })),
    unmatched: result.fill?.unmatched ?? [],
    ...(result.rejected ? { rejected: result.rejected } : {}),
    ...(lower.endsWith('.md') ? {} : { check: await summarize(k, bytes) }),
  };
}

async function cmdConvert({ positional, flags }) {
  const input = readInput(positional[0]);
  const output = String(flags.output ?? '');
  const lower = output.toLowerCase();
  const detected = sniff(input.buffer);
  const warnings = [];
  let bytes;
  if (lower.endsWith('.hwpx')) {
    if (detected !== 'hwp') throw new UsageError(`convert to .hwpx needs a binary HWP 5 input (got ${detected})`);
    const k = await kordoc();
    bytes = await k.hwpToHwpx(new Uint8Array(input.buffer), flags.password ? { password: String(flags.password) } : {});
  } else if (lower.endsWith('.hwp')) {
    if (detected !== 'zip') throw new UsageError(`convert to .hwp needs an HWPX input (got ${detected})`);
    const k = await kordoc({ hwpWriter: true });
    bytes = await k.hwpxToHwp(new Uint8Array(input.buffer), { warnings });
  } else {
    throw new UsageError('output must end in .hwpx or .hwp');
  }
  const written = writeOutput(output, bytes, [input.full]);
  const k = await kordoc();
  return { ok: true, command: 'convert', input: input.full, output: written, from: detected === 'zip' ? 'hwpx' : detected, to: lower.endsWith('.hwp') ? 'hwp' : 'hwpx', bytes: bytes.length, check: await summarize(k, bytes), warnings };
}

async function cmdDeps({ flags }) {
  const dir = ensureDeps({ hwpWriter: Boolean(flags.hwp) });
  return { ok: true, command: 'deps', dir, kordoc: installedVersion(dir, 'kordoc'), rhwp: installedVersion(dir, '@rhwp/core') };
}

const COMMANDS = { read: cmdRead, create: cmdCreate, fields: cmdFields, fill: cmdFill, convert: cmdConvert, deps: cmdDeps };

const USAGE = `usage: hangul.mjs <command> ...
  read    <file.hwp|file.hwpx> [--out-dir DIR] [--tables json|csv|none] [--pages 1-3]
  create  <input.md|input.json|-> -o <out.hwpx|out.hwp> [--preset ${PRESETS.join('|')}] [--org NAME] [--date "2026. 12. 4."] [--approval 담당,팀장] [--font myeongjo|gothic] [--toc] [--no-cover]
  fields  <form.hwpx|form.hwp>
  fill    <form.hwpx|form.hwp> --fields values.json -o <out.hwpx|out.hwp|out.md> [--require-unique]
  convert <in.hwp> -o <out.hwpx>   |   <in.hwpx> -o <out.hwp>
  deps    [--hwp]`;

async function main(argv) {
  const [command, ...rest] = argv;
  const handler = COMMANDS[command];
  if (!handler) {
    process.stdout.write(JSON.stringify({ ok: false, error: command ? `unknown command '${command}'` : 'missing command', usage: USAGE }) + '\n');
    return 1;
  }
  try {
    const result = await handler(parseArgs(rest));
    process.stdout.write(JSON.stringify(result) + '\n');
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(JSON.stringify({ ok: false, command, error: message }) + '\n');
    return error instanceof DependencyError ? 2 : 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
