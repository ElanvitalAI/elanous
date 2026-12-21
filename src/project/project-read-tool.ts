// PROJECT-CHAT-READ (대표 12-08 예행 3 D10 · «지연된 과제 보여줘» 오답) — the project chat's read tool.
//
// Situation: a project turn carries retrieved passages (excerpts). When they were partial the model had no tool that reads a
// project spreadsheet (Read refuses binary .xlsx), so it spent its steps on tool discovery (capability_search · ToolSearch)
// and the W5-G «no content read in 4 steps» guard answered «cannot tell which tasks are delayed».
// Answer: `project_read` reads the project's own files — spreadsheets row by row, documents by page/line — and returns the
// matching rows as CSV resources, which the chat renders as a sheet widget (sort · filter · search). With no query and no file
// it lists the project's files, outputs newest first (a report made earlier opens again from here).
//
// 세 얼굴: 관측 = debug.log('project.read', …) per call (files · rows · mode) · 판단 근거 = the rows and their source cells
// (file · sheet · row) in the result · 수복과 인계 = a missing/unsafe file is an error the model reads (no guess).

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { debug } from '../debug/log.js';
import { extractKnowledgeSegments, getProjectKnowledge, isSupportedKnowledgeFile, projectQueryTerms, type ProjectKnowledgePolicy } from './project-knowledge.js';
import { ProjectStore } from './project-store.js';

export const PROJECT_READ_NAME = 'project_read';

const SHEET_EXTENSIONS = new Set(['.xlsx', '.xls', '.csv', '.tsv']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build']);
/** The folder an organ writes its deliverables to (outputs/<organ>-<run>/…) — read on request, never by a plain query. */
const OUTPUTS_DIR = 'outputs';

export const PROJECT_READ_SPEC = {
  name: PROJECT_READ_NAME,
  description: 'Read this project\'s own files: spreadsheets row by row (every sheet, every column), documents by page or line, '
    + 'and the outputs an organ made (outputs/ — reports, workbooks). Use it FIRST for any question about the project\'s data '
    + '(tasks, status, delays, owners, budgets, deadlines, decisions) when the retrieved passages do not already show the rows — '
    + 'do not search for other tools. query = words to match in rows (e.g. «지연», «로봇사업부»); file = one project file as cited '
    + '(e.g. context/rnd/robotics-rnd-tasks.xlsx or outputs/…/rnd.rollup.xlsx); no query and no file = list the files, newest '
    + 'outputs first. Matching rows come back as a table the chat shows as a sheet (sort, filter, search).',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      query: { type: 'string', description: 'Words to match in rows or lines. Omit to read a whole file.' },
      file: { type: 'string', description: 'A project-relative file (as cited). Omit to search every project file.' },
      sheet: { type: 'string', description: 'Only this sheet of a workbook.' },
      scope: { enum: ['sources', 'outputs', 'all'], type: 'string', description: 'sources (default) · outputs (organ deliverables) · all.' },
    },
  },
} as const;

export interface ProjectReadArgs { readonly query?: unknown; readonly file?: unknown; readonly sheet?: unknown; readonly scope?: unknown }

interface FileRef { readonly rel: string; readonly abs: string; readonly mtimeMs: number; readonly bytes: number; readonly output: boolean }
interface Table { readonly file: string; readonly sheet: string; readonly header: string[]; readonly rows: Array<{ row: number; cells: string[] }>; readonly headerRow?: number }

const csvCell = (cell: string): string => /[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
const toCsv = (rows: readonly (readonly string[])[]): string => rows.map((row) => row.map(csvCell).join(',')).join('\n');
const isOutput = (rel: string): boolean => rel === OUTPUTS_DIR || rel.startsWith(`${OUTPUTS_DIR}/`);

function projectFolder(projectId: string, configRoot?: string): string {
  const p = new ProjectStore(configRoot).get(projectId);
  if (!p?.primaryFolder) throw new Error('This project has no folder to read.');
  return realpathSync(p.primaryFolder);
}

/**
 * The project's readable files: each scope (sources · outputs/) is walked on its own, newest first, then capped at `max` —
 * a large sources tree never pushes the newest outputs out. A link is followed only when its real path stays inside the
 * project. `omitted` counts files left out by the cap (the result says so).
 */
function walk(folder: string, max: number): { files: FileRef[]; omitted: number } {
  const seen = new Set<string>();
  // every file is looked at before the cap is applied (the newest output may sort last by name)
  const scan = (root: string): FileRef[] => {
    const out: FileRef[] = [];
    const visit = (dir: string): void => {
      let names: string[];
      try { names = readdirSync(dir).sort(); } catch { return; }
      for (const name of names) {
        if (name.startsWith('.') || SKIP_DIRS.has(name) || (dir === folder && root === folder && name === OUTPUTS_DIR)) continue;
        let real: string;
        try { real = realpathSync(join(dir, name)); } catch { continue; }
        const rel = relative(folder, real);
        if (!rel || rel.startsWith('..') || isAbsolute(rel) || seen.has(real)) continue;
        let st;
        try { st = statSync(real); } catch { continue; }
        if (st.isDirectory()) { seen.add(real); visit(real); }
        else if (st.isFile() && isSupportedKnowledgeFile(name)) {
          seen.add(real);
          const relPosix = relative(folder, join(dir, name)).split(sep).join('/');
          out.push({ rel: relPosix, abs: real, mtimeMs: st.mtimeMs, bytes: st.size, output: isOutput(relPosix) });
        }
      }
    };
    visit(root);
    return out;
  };
  const outputs = scan(join(folder, OUTPUTS_DIR));
  const sources = scan(folder).filter((f) => !f.output);
  const newest = (a: FileRef, b: FileRef) => b.mtimeMs - a.mtimeMs;
  const keptOutputs = outputs.sort(newest).slice(0, max);
  // sources too: newest first before the cap (the omitted count says how many older files were left out)
  const keptSources = sources.sort(newest).slice(0, max);
  return { files: [...keptOutputs, ...keptSources], omitted: outputs.length - keptOutputs.length + sources.length - keptSources.length };
}

/** A project-relative (or absolute) file, resolved inside the project folder only. */
function resolveFile(folder: string, file: string): FileRef {
  const abs = isAbsolute(file) ? file : join(folder, ...file.replace(/^\.\//, '').split('/'));
  let real: string;
  try { real = realpathSync(abs); } catch { throw new Error(`No such project file: ${file}`); }
  const rel = relative(folder, real);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`Not a file of this project: ${file}`);
  const st = statSync(real);
  if (!st.isFile()) throw new Error(`Not a file: ${file}`);
  if (!isSupportedKnowledgeFile(real)) throw new Error(`Unsupported file type: ${extname(real) || file}`);
  const relPosix = rel.split(sep).join('/');
  return { rel: relPosix, abs: real, mtimeMs: st.mtimeMs, bytes: st.size, output: isOutput(relPosix) };
}

async function readTables(ref: FileRef, sheetName: string | undefined): Promise<Table[]> {
  const XLSX = await import('xlsx');
  const ext = extname(ref.abs).toLowerCase();
  const data = readFileSync(ref.abs);
  const wb = ext === '.csv' || ext === '.tsv'
    ? XLSX.read(data.toString('utf8'), { type: 'string', raw: true, ...(ext === '.tsv' ? { FS: '\t' } : {}) })
    : XLSX.read(data);
  const tables: Table[] = [];
  for (const name of wb.SheetNames) {
    if (sheetName && name !== sheetName) continue;
    const sheet = wb.Sheets[name];
    if (!sheet?.['!ref']) continue;
    // blank rows stay in the grid so every row keeps its real sheet row number (then they are dropped)
    const grid = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true })
      .map((row) => row.map((cell) => String(cell ?? '')));
    const firstRow = XLSX.utils.decode_range(sheet['!ref']).s.r + 1;
    const numbered = grid.map((cells, i) => ({ row: firstRow + i, cells })).filter((r) => r.cells.some((c) => c.trim()));
    if (numbered.length === 0) continue;
    // the first row is a header only when it reads like one (labels: no numbers or dates, no repeats); otherwise every row is
    // data under «Column A…» names — a headerless sheet keeps its first row
    const first = numbered[0]!.cells.filter((c) => c.trim());
    const looksHeader = numbered.length > 1 && first.length > 0 && new Set(first).size === first.length
      && first.every((c) => !/^[-+]?[\d.,]+%?$/.test(c.trim()) && !/^\d{4}-\d{2}-\d{2}/.test(c.trim()));
    const width = Math.max(...numbered.map((r) => r.cells.length));
    const header = looksHeader ? numbered[0]!.cells : Array.from({ length: width }, (_, i) => `Column ${XLSX.utils.encode_col(i)}`);
    const body = looksHeader ? numbered.slice(1) : numbered;
    tables.push({ file: ref.rel, sheet: name, header: Array.from({ length: width }, (_, i) => header[i] ?? ''),
      ...(looksHeader ? { headerRow: numbered[0]!.row } : {}),
      rows: body.map((r) => ({ row: r.row, cells: Array.from({ length: width }, (_, i) => r.cells[i] ?? '') })) });
  }
  return tables;
}

/**
 * The rows of `tables` the query asks for. A query word found in no data row but in a column name, sheet or file name names
 * the subject («과제») and is not a filter; a word found nowhere is a condition nothing meets — no rows (never «ignore it»).
 * When every filter word equals a whole cell (a status value «지연»), only those exact rows are kept — a free-text issue that
 * merely mentions the word («1주 지연 예상» on an at-risk row) is not the answer.
 * A first row read as a header is only certain when another table shares it; a lone sheet's first row may be data
 * (`['RB-A', '정상']`), so there it is searched as a row too (it still names the columns).
 */
export function selectRows(tables: readonly Table[], groups: readonly (readonly string[])[]): { tables: Table[]; mode: 'exact' | 'contains' | 'all' | 'none' } {
  const low = (s: string) => s.toLowerCase();
  const contains = (cells: readonly string[], g: readonly string[]) => cells.some((c) => g.some((a) => low(c).includes(a)));
  const equals = (cells: readonly string[], g: readonly string[]) => cells.some((c) => g.some((a) => low(c.trim()) === a));
  const key = (t: Table) => JSON.stringify(t.header);
  const shared = (t: Table) => tables.some((o) => o !== t && key(o) === key(t));
  const rowsOf = (t: Table) => t.headerRow !== undefined && !shared(t) ? [{ row: t.headerRow, cells: [...t.header] }, ...t.rows] : t.rows;
  // a whole read keeps the first row as the column names (still on screen — never dropped, never doubled)
  if (groups.length === 0) return { tables: [...tables], mode: 'all' };
  const inRows = (g: readonly string[]) => tables.some((t) => rowsOf(t).some((r) => contains(r.cells, g)));
  const names = (g: readonly string[]) => tables.some((t) => contains([...t.header, t.sheet, t.file], g));
  if (groups.some((g) => !inRows(g) && !names(g))) return { tables: [], mode: 'none' };
  const filters = groups.filter(inRows);
  if (filters.length === 0) return { tables: [...tables], mode: 'all' };
  // each filter word decides by COLUMN: where the word equals a whole cell (a status «지연» under «상태»), a table that has
  // that column must hold the word exactly there; elsewhere (no such column) the word is contained anywhere — «지연 로봇» =
  // 상태 지연 AND a cell containing 로봇, and an unrelated «로봇» cell in another table's column changes nothing here
  const exactCols = filters.map((g) => {
    const cols = new Set<string>();
    for (const t of tables) for (const r of rowsOf(t)) r.cells.forEach((c, i) => { if (g.some((a) => low(c.trim()) === a)) cols.add(t.header[i] ?? `#${i}`); });
    return cols;
  });
  const matches = (t: Table, cells: readonly string[], g: readonly string[], i: number): boolean => {
    const cols = t.header.map((h, k) => exactCols[i]!.has(h || `#${k}`) ? k : -1).filter((k) => k >= 0);
    return cols.length ? cols.some((k) => g.some((a) => low((cells[k] ?? '').trim()) === a)) : contains(cells, g);
  };
  const picked = tables
    .map((t) => ({ ...t, rows: rowsOf(t).filter((r) => filters.every((g, i) => matches(t, r.cells, g, i))) }))
    .filter((t) => t.rows.length > 0);
  if (picked.length === 0) return { tables: [], mode: 'none' };
  const tests = exactCols.map((c) => c.size > 0 ? equals : contains);
  return { tables: picked, mode: tests.every((t) => t === equals) ? 'exact' : 'contains' };
}

/**
 * Tables with the same columns merge into one sheet; every sheet leads with a «Source» column (file · sheet · row). Rows past
 * the budget are counted in `omittedRows` (a table left out entirely counts too) — the result never looks complete when cut.
 */
function mergeTables(tables: readonly Table[], maxRows: number): { sheets: Array<{ name: string; csv: string; rows: number }>; omittedRows: number } {
  const groups = new Map<string, Table[]>();
  for (const t of tables) {
    const key = JSON.stringify(t.header);
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const sheets: Array<{ name: string; csv: string; rows: number }> = [];
  let budget = maxRows;
  let omittedRows = 0;
  for (const group of groups.values()) {
    const all = group.flatMap((t) => t.rows.map((r) => ({ t, r })));
    const kept = all.slice(0, Math.max(0, budget));
    omittedRows += all.length - kept.length;
    if (kept.length === 0) continue;
    budget -= kept.length;
    const header = ['Source', ...group[0]!.header];
    // 예행 4 — the Source cell is the file NAME (an outputs/<run>/… path made every row five lines tall in the widget);
    // the full project paths ride in the result's `files` and the summary's «Files:» line
    const body = kept.map(({ t, r }) => [`${t.file.split('/').pop()} · ${t.sheet} · row ${r.row}`, ...r.cells]);
    const base = (file: string) => file.split('/').pop()!.replace(/\.[^.]+$/, '');
    const name = `${group.map((t) => base(t.file)).filter((v, i, a) => a.indexOf(v) === i).join(' + ')} · ${group[0]!.sheet}`;
    sheets.push({ name, csv: toCsv([header, ...body]), rows: kept.length });
  }
  return { sheets, omittedRows };
}

async function readTextMatches(ref: FileRef, groups: readonly (readonly string[])[], maxLines: number): Promise<{ lines: string[]; omitted: number }> {
  const segments = await extractKnowledgeSegments(ref.abs, ref.rel);
  const lines: string[] = [];
  let omitted = 0;
  for (const seg of segments) {
    const where = seg.locator ? `${ref.rel} · ${seg.locator}` : ref.rel;
    for (const line of seg.text.split(/\r?\n/)) {
      const low = line.toLowerCase();
      if (!line.trim() || !(groups.length === 0 || groups.every((g) => g.some((a) => low.includes(a))))) continue;
      if (lines.length >= maxLines) omitted += 1; else lines.push(`${where}: ${line.trim()}`);
    }
  }
  return { lines, omitted };
}

export interface ProjectReadOptions { readonly configRoot?: string; readonly policy?: ProjectKnowledgePolicy }

export async function dispatchProjectRead(projectId: string, args: ProjectReadArgs, opts: ProjectReadOptions = {}): Promise<Record<string, unknown>> {
  const policy = opts.policy ?? getProjectKnowledge().policy;
  const folder = projectFolder(projectId, opts.configRoot);
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined;
  const sheet = typeof args.sheet === 'string' && args.sheet.trim() ? args.sheet.trim() : undefined;
  const scope = args.scope === 'outputs' || args.scope === 'all' ? args.scope : 'sources';
  // an explicit file is read without walking the tree
  const walked = file ? { files: [] as FileRef[], omitted: 0 } : walk(folder, policy.readMaxFiles);
  const all = walked.files;

  if (!query && !file) {
    // A listing shows every file (outputs first, newest first) unless the caller named a scope.
    const listed = all.filter((f) => args.scope === undefined || scope === 'all' || (scope === 'outputs') === f.output)
      .sort((a, b) => Number(b.output) - Number(a.output) || b.mtimeMs - a.mtimeMs);
    const rows = listed.map((f) => [f.rel, f.output ? 'output' : 'source', new Date(f.mtimeMs).toISOString(), String(f.bytes)]);
    debug.log('project.read', 'listed', { files: listed.length, scope, omitted: walked.omitted });
    return {
      project: projectId, files: listed.map((f) => f.rel), ...(walked.omitted ? { omittedFiles: walked.omitted } : {}),
      content: [{ type: 'resource', resource: { uri: 'file:///project-files.csv', mimeType: 'text/csv', text: toCsv([['File', 'Kind', 'Modified', 'Bytes'], ...rows]) } }],
    };
  }

  const targets = file ? [resolveFile(folder, file)]
    : all.filter((f) => scope === 'all' || (scope === 'outputs' ? f.output : !f.output));
  const groups = projectQueryTerms(query, policy);
  const sheetFiles = targets.filter((f) => SHEET_EXTENSIONS.has(extname(f.abs).toLowerCase()));
  const textFiles = targets.filter((f) => !SHEET_EXTENSIONS.has(extname(f.abs).toLowerCase()));
  const tables: Table[] = [];
  const failed: string[] = [];
  for (const ref of sheetFiles) {
    try { tables.push(...await readTables(ref, sheet)); } catch { failed.push(ref.rel); }
  }
  const selected = selectRows(tables, groups);
  const { sheets, omittedRows } = mergeTables(selected.tables, policy.readMaxRows);
  const rowCount = sheets.reduce((n, s) => n + s.rows, 0);
  const lines: string[] = [];
  let omittedLines = 0;
  if (query || textFiles.length === targets.length) {
    for (const ref of textFiles) {
      try {
        const got = await readTextMatches(ref, groups, Math.max(0, policy.readMaxRows - lines.length));
        lines.push(...got.lines); omittedLines += got.omitted;
      } catch { failed.push(ref.rel); }
    }
  }
  debug.log('project.read', 'read', { files: targets.length, sheets: sheets.length, rows: rowCount, lines: lines.length, mode: selected.mode, failed: failed.length });
  const summary = [
    `Project read: ${rowCount} row(s) in ${sheets.length} table(s)${lines.length ? ` · ${lines.length} matching line(s)` : ''}`
      + (query ? ` for «${query}»` : '') + (selected.mode === 'exact' ? ' (rows whose cell equals the query word)' : '') + '.',
    ...(omittedLines ? [`Only the first ${policy.readMaxRows} matching lines are shown — ${omittedLines} more line(s) are left out.`] : []),
    ...(omittedRows ? [`Only the first ${policy.readMaxRows} rows are shown — ${omittedRows} more row(s) matched and are left out.`] : []),
    ...(walked.omitted && !file ? [`${walked.omitted} project file(s) were not searched (file limit ${policy.readMaxFiles} per scope).`] : []),
    ...(failed.length ? [`Unreadable: ${failed.join(', ')}`] : []),
    ...(rowCount === 0 && lines.length === 0 ? ['Nothing in the project files matched. Say so; do not guess.'] : []),
    'Cite file · sheet · row from the Source column. The table is shown to the user as a sheet.',
    ...(sheets.length ? [`Files: ${[...new Set(selected.tables.map((t) => t.file))].join(', ')}`] : []),
    ...(lines.length ? ['', ...lines] : []),
  ].join('\n');
  return {
    project: projectId, query, mode: selected.mode, rows: rowCount, files: targets.map((f) => f.rel),
    ...(omittedRows ? { omittedRows } : {}), ...(omittedLines ? { omittedLines } : {}),
    content: [
      { type: 'text', text: summary },
      ...sheets.map((s) => ({ type: 'resource', resource: { uri: `file:///${encodeURIComponent(s.name)}.csv`, mimeType: 'text/csv', text: s.csv } })),
    ],
  };
}
