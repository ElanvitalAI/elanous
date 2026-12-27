import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, posix, resolve, sep } from 'node:path';

export const GENERATED_FILE_EXCLUSIONS: readonly string[] = [
  'dist/**',
  'coverage/**',
  'docs/generated/**',
  '**/__generated__/**',
  '**/generated/**',
  '**/*.gen.*',
  '**/*.generated.*',
  '**/*.d.ts',
  '**/*.min.js',
  '**/*.min.mjs',
];

export interface DuplicateBlock {
  name: string;
  file: string;
  startLine: number;
  endLine: number;
  lines: number;
  otherFile: string;
  otherStartLine: number;
  otherEndLine: number;
  signature: string;
}

export interface UnusedExport {
  name: string;
  file: string;
  line: number;
}

export interface QualityCounts {
  duplicates: number;
  unusedExports: number;
  total: number;
}

export type CopiesAndDeadCodeComparison =
  | {
      kind: 'measured';
      baseCommit: string;
      minLines: number;
      excludedPatterns: readonly string[];
      main: QualityCounts;
      head: QualityCounts;
      addedDuplicates: DuplicateBlock[];
      addedUnusedExports: UnusedExport[];
      totalIncreased: boolean;
      ok: boolean;
      reportLines: string[];
      /** What main itself cannot parse: left out here, and a red of main. */
      unparsedOnMain: { file: string; why: string }[];
    }
  | { kind: 'unavailable'; reason: string };

export interface CompareOptions {
  baseRef?: string;
  minLines?: number;
  exclude?: readonly string[];
}

interface BlockLocation {
  file: string;
  startLine: number;
  endLine: number;
  name: string;
}

interface ScanResult {
  duplicatesBySig: Map<string, BlockLocation[]>;
  duplicateCount: number;
  unusedExports: UnusedExport[];
  /** Files that do not parse, with the reason: their imports and exports are not known. */
  unparsed: Map<string, string>;
}

const SOURCE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const TEST_FILE_RE = /(?:^|\/)(?:test|tests|__tests__|__fixtures__)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

function isEntrypoint(path: string): boolean {
  return path.startsWith('bin/') || path === 'src/index.ts' || path.startsWith('src/ux-sim/sim-world/');
}

function isExcluded(path: string, globs: readonly Bun.Glob[]): boolean {
  if (path === 'node_modules' || path.startsWith('node_modules/') || path.includes('/node_modules/')) return true;
  if (path === '.git' || path.startsWith('.git/') || path.includes('/.git/')) return true;
  return globs.some((glob) => glob.match(path));
}

function git(root: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

function readGitBlobs(root: string, shas: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (!shas.length) return out;
  const unique = [...new Set(shas)];
  const CHUNK_SIZE = 500;
  for (let start = 0; start < unique.length; start += CHUNK_SIZE) {
    const chunk = unique.slice(start, start + CHUNK_SIZE);
    const result = spawnSync('git', ['cat-file', '--batch'], {
      cwd: root,
      input: `${chunk.join('\n')}\n`,
      encoding: null,
      timeout: 60_000,
      maxBuffer: 256 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      throw new Error(`git cat-file --batch failed: ${result.error?.message ?? result.stderr?.toString('utf8').trim()}`);
    }
    const buf = result.stdout;
    let offset = 0;
    for (const expectedSha of chunk) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl < 0) throw new Error(`Malformed git cat-file header for ${expectedSha}`);
      const header = buf.subarray(offset, nl).toString('utf8');
      offset = nl + 1;
      if (header.endsWith(' missing')) throw new Error(`Missing git blob ${expectedSha}`);
      const parts = header.split(' ');
      const size = Number(parts[2]);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error(`Invalid git blob size for ${expectedSha}`);
      const body = buf.subarray(offset, offset + size).toString('utf8');
      offset += size + 1;
      out.set(expectedSha, body);
    }
  }
  return out;
}

function loadMainFiles(root: string, commit: string, globs: readonly Bun.Glob[]): Map<string, string> {
  const listing = git(root, ['ls-tree', '-r', '-z', commit]);
  const entries: Array<{ path: string; sha: string }> = [];
  for (const row of listing.split('\0')) {
    if (!row) continue;
    const tab = row.indexOf('\t');
    if (tab < 0) continue;
    const meta = row.slice(0, tab).split(' ');
    const path = row.slice(tab + 1);
    if (meta[1] !== 'blob' || !SOURCE_EXT_RE.test(path) || isExcluded(path, globs)) continue;
    entries.push({ path, sha: meta[2]! });
  }
  const blobs = readGitBlobs(root, entries.map((e) => e.sha));
  const files = new Map<string, string>();
  for (const { path, sha } of entries) {
    const text = blobs.get(sha);
    if (text === undefined) throw new Error(`Unreadable main blob ${path}`);
    files.set(path, text);
  }
  return files;
}

function loadHeadFiles(root: string, globs: readonly Bun.Glob[]): Map<string, string> {
  const listing = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const files = new Map<string, string>();
  for (const rawPath of listing.split('\0')) {
    if (!rawPath) continue;
    const path = rawPath.split(sep).join('/');
    if (!SOURCE_EXT_RE.test(path) || isExcluded(path, globs)) continue;
    const abs = resolve(root, rawPath);
    if (!existsSync(abs)) continue;
    files.set(path, readFileSync(abs, 'utf8'));
  }
  return files;
}

function extractBlockName(rawLines: readonly string[], file: string, startLine: number, endLine: number): string {
  const declRe = /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=)/;
  const from = Math.max(0, startLine - 1);
  const to = Math.min(rawLines.length - 1, startLine + 4, endLine - 1);
  for (let i = from; i <= to; i++) {
    const match = declRe.exec(rawLines[i]!);
    if (match) return match[1] ?? match[2] ?? match[3]!;
  }
  for (let i = from - 1; i >= Math.max(0, from - 5); i--) {
    const match = declRe.exec(rawLines[i]!);
    if (match) return match[1] ?? match[2] ?? match[3]!;
  }
  return `${file}:${startLine}-${endLine}`;
}

function windowsEqual(normA: readonly string[], startA: number, normB: readonly string[], startB: number, minLines: number): boolean {
  for (let k = 0; k < minLines; k++) {
    if (normA[startA + k] !== normB[startB + k]) return false;
  }
  return true;
}

function detectDuplicates(files: ReadonlyMap<string, string>, minLines: number, cache = false): { bySig: Map<string, BlockLocation[]>; count: number } {
  const parsed: Array<{ file: string; norm: string[] }> = [];
  const seenOnce = new Map<number, number>();
  const multi = new Map<number, number[]>();

  for (const [file, text] of files) {
    const prepared = cachedBlob(file, text, minLines, cache);
    const { norm, windows } = prepared;
    if (norm.length < minLines) continue;
    const fileIdx = parsed.length;
    parsed.push({ file, norm });

    for (const [i, key] of windows) {
      const packed = fileIdx * 0x100000 + i;
      const existingList = multi.get(key);
      if (existingList) {
        existingList.push(packed);
      } else {
        const first = seenOnce.get(key);
        if (first !== undefined) {
          seenOnce.delete(key);
          multi.set(key, [first, packed]);
        } else {
          seenOnce.set(key, packed);
        }
      }
    }
  }
  seenOnce.clear();

  const bySig = new Map<string, Map<string, BlockLocation>>();
  for (const occs of multi.values()) {
    occs.sort((a, b) => a - b);
    for (let i = 0; i < occs.length; i++) {
      const paVal = occs[i]!;
      const fileIdxA = Math.floor(paVal / 0x100000);
      const startA = paVal % 0x100000;
      const pa = parsed[fileIdxA]!;
      for (let j = i + 1; j < occs.length; j++) {
        const pbVal = occs[j]!;
        const fileIdxB = Math.floor(pbVal / 0x100000);
        const startB = pbVal % 0x100000;
        if (fileIdxA === fileIdxB && startB - startA < minLines) continue;
        const pb = parsed[fileIdxB]!;
        if (!windowsEqual(pa.norm, startA, pb.norm, startB, minLines)) continue;
        if (startA > 0 && startB > 0 && pa.norm[startA - 1] === pb.norm[startB - 1]) continue;
        let len = minLines;
        while (startA + len < pa.norm.length && startB + len < pb.norm.length && pa.norm[startA + len] === pb.norm[startB + len]) {
          if (fileIdxA === fileIdxB && startA + len >= startB) break;
          len++;
        }
        const sig = createHash('sha256').update(pa.norm.slice(startA, startA + len).join('\n')).digest('hex').slice(0, 16);
        let locs = bySig.get(sig);
        if (!locs) {
          locs = new Map();
          bySig.set(sig, locs);
        }
        const locA: BlockLocation = {
          file: pa.file,
          startLine: startA + 1,
          endLine: startA + len,
          name: extractBlockName(pa.norm, pa.file, startA + 1, startA + len),
        };
        const locB: BlockLocation = {
          file: pb.file,
          startLine: startB + 1,
          endLine: startB + len,
          name: extractBlockName(pb.norm, pb.file, startB + 1, startB + len),
        };
        locs.set(`${locA.file}:${locA.startLine}-${locA.endLine}`, locA);
        locs.set(`${locB.file}:${locB.startLine}-${locB.endLine}`, locB);
      }
    }
  }

  const result = new Map<string, BlockLocation[]>();
  let count = 0;
  for (const [sig, locs] of bySig) {
    const list = [...locs.values()].sort((a, b) => a.file.localeCompare(b.file) || a.startLine - b.startLine);
    if (list.length >= 2) {
      result.set(sig, list);
      count += list.length - 1;
    }
  }
  return { bySig: result, count };
}

function resolveRelativeImport(fromFile: string, specifier: string, fileSet: ReadonlySet<string>): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  if (fileSet.has(base)) return base;
  const withoutJs = base.replace(/\.(?:js|jsx|mjs|cjs)$/i, '');
  const exts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
  for (const ext of exts) {
    if (fileSet.has(`${withoutJs}${ext}`)) return `${withoutJs}${ext}`;
    if (fileSet.has(`${base}${ext}`)) return `${base}${ext}`;
  }
  for (const ext of exts) {
    if (fileSet.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
  }
  return undefined;
}

function parseNamedSpecifiers(clause: string): string[] {
  const names: string[] = [];
  for (const raw of clause.split(',')) {
    const part = raw.trim().replace(/^type\s+/, '');
    if (!part) continue;
    const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+[A-Za-z_$][\w$]*$/.exec(part);
    if (asMatch) names.push(asMatch[1]!);
    else if (/^[A-Za-z_$][\w$]*$/.test(part)) names.push(part);
  }
  return names;
}

function markImportedNames(text: string, specifier: string, targetExports: ReadonlySet<string>, used: Set<string>): void {
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nsRe = new RegExp(`import\\s+\\*\\s+as\\s+([A-Za-z_$][\\w$]*)\\s+from\\s+['"]${escaped}['"]`, 'g');
  let m: RegExpExecArray | null;
  while ((m = nsRe.exec(text))) {
    const ns = m[1]!;
    if (new RegExp(`\\b${ns}\\[|\\.\\.\\.${ns}\\b`).test(text)) {
      for (const exp of targetExports) used.add(exp);
      return;
    }
    const propRe = new RegExp(`\\b${ns}\\.([A-Za-z_$][\\w$]*)\\b`, 'g');
    let p: RegExpExecArray | null;
    while ((p = propRe.exec(text))) used.add(p[1]!);
    const stripped = text.replace(new RegExp(`\\b${ns}\\.[A-Za-z_$][\\w$]*\\b`, 'g'), '');
    if (new RegExp(`\\b${ns}\\b`).test(stripped.replace(m[0], ''))) {
      for (const exp of targetExports) used.add(exp);
    }
  }

  const defAndNamedRe = new RegExp(`import\\s+([A-Za-z_$][\\w$]*)(?:\\s*,\\s*\\{([^}]*)\\})?\\s+from\\s+['"]${escaped}['"]`, 'g');
  while ((m = defAndNamedRe.exec(text))) {
    if (m[1] !== 'type') used.add('default');
    if (m[2]) for (const name of parseNamedSpecifiers(m[2])) used.add(name);
  }

  const namedRe = new RegExp(`(?:import|export)\\s*(?:type\\s*)?\\{([^}]*)\\}\\s*from\\s+['"]${escaped}['"]`, 'g');
  while ((m = namedRe.exec(text))) {
    for (const name of parseNamedSpecifiers(m[1]!)) used.add(name);
  }

  const starExportRe = new RegExp(`export\\s*\\*\\s*(?:as\\s+[A-Za-z_$][\\w$]*\\s+)?from\\s+['"]${escaped}['"]`, 'g');
  if (starExportRe.test(text)) {
    for (const exp of targetExports) used.add(exp);
  }

  const dynRe = new RegExp(`(?:import|require)\\s*\\(\\s*['"]${escaped}['"]\\s*\\)`, 'g');
  if (dynRe.test(text)) {
    for (const exp of targetExports) used.add(exp);
  }
}

function findExportLine(text: string, name: string): number {
  const lines = text.split(/\r?\n/);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declRe = name === 'default'
    ? /^\s*export\s+default\b/
    : new RegExp(`^\\s*export\\s+(?:async\\s+)?(?:function\\*?\\s+${escaped}\\b|class\\s+${escaped}\\b|(?:const|let|var|enum)\\s+${escaped}\\b|\\{[^}]*\\b${escaped}\\b)`);
  for (let i = 0; i < lines.length; i++) {
    if (declRe.test(lines[i]!)) return i + 1;
  }
  const fallbackRe = new RegExp(`\\b${escaped}\\b`);
  for (let i = 0; i < lines.length; i++) {
    if (fallbackRe.test(lines[i]!)) return i + 1;
  }
  return 1;
}

function detectUnusedExports(files: ReadonlyMap<string, string>, unparsed: Map<string, string>, minLines: number, cache = false): UnusedExport[] {
  const fileSet = new Set(files.keys());
  const exportsByFile = new Map<string, Set<string>>();
  const importsByFile = new Map<string, Array<{ kind: string; path: string }>>();

  for (const [file, text] of files) {
    const prepared = cachedBlob(file, text, minLines, cache);
    if (prepared.error !== undefined) {
      unparsed.set(file, prepared.error);
      continue;
    }
    const scan = prepared.scan!;
    if (scan.exports.length && !TEST_FILE_RE.test(file) && !isEntrypoint(file)) {
      exportsByFile.set(file, new Set(scan.exports));
    }
    if (scan.imports.length) {
      importsByFile.set(file, scan.imports);
    }
  }

  const usedByFile = new Map<string, Set<string>>();
  for (const [importer, imports] of importsByFile) {
    const text = files.get(importer)!;
    for (const imp of imports) {
      if (!imp.path.startsWith('.')) continue;
      const target = resolveRelativeImport(importer, imp.path, fileSet);
      if (!target || target === importer) continue;
      const targetExports = exportsByFile.get(target);
      if (!targetExports) continue;
      let used = usedByFile.get(target);
      if (!used) {
        used = new Set();
        usedByFile.set(target, used);
      }
      markImportedNames(text, imp.path, targetExports, used);
    }
  }

  const unused: UnusedExport[] = [];
  for (const [file, exports] of exportsByFile) {
    const used = usedByFile.get(file);
    const text = files.get(file)!;
    for (const name of exports) {
      if (used?.has(name)) continue;
      unused.push({ name, file, line: findExportLine(text, name) });
    }
  }
  return unused.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.name.localeCompare(b.name));
}

export function scanCopiesAndDeadCode(files: ReadonlyMap<string, string>, minLines = 30, cache = false): ScanResult {
  const { bySig, count } = detectDuplicates(files, minLines, cache);
  const unparsed = new Map<string, string>();
  const unusedExports = detectUnusedExports(files, unparsed, minLines, cache);
  return { duplicatesBySig: bySig, duplicateCount: count, unusedExports, unparsed };
}

// Bump whenever the scan semantics, Bun scanner, or serialized form changes.
const COUNTER_VERSION = `2-${Bun.version}`;

type BlobScan = { norm: string[]; windows: [number, number][]; scan?: { exports: string[]; imports: { kind: string; path: string }[] }; error?: string };

function cachedBlob(file: string, text: string, minLines: number, cache: boolean): BlobScan {
  const content = Buffer.from(text, 'utf8');
  const blob = createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
  const key = createHash('sha256').update(JSON.stringify([COUNTER_VERSION, blob, file.endsWith('x'), minLines])).digest('hex');
  let path: string | undefined;
  if (cache) try {
    const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
    path = join(effectiveInstanceRoot(), 'cache', 'quality-blobs', `${key}.json`);
    const entry = JSON.parse(readFileSync(path, 'utf8')) as { payload: string; checksum: string };
    if (typeof entry.payload === 'string' && createHash('sha256').update(entry.payload).digest('hex') === entry.checksum) {
      const data = JSON.parse(entry.payload);
      if (data.key === key && data.version === COUNTER_VERSION && Array.isArray(data.value?.norm) && Array.isArray(data.value?.windows)
          && (typeof data.value.error === 'string' || (Array.isArray(data.value.scan?.exports) && Array.isArray(data.value.scan?.imports)))) {
        return data.value;
      }
    }
  } catch { /* missing or damaged cache */ }
  const norm = text.split(/\r?\n/).map(line => line.trim());
  const windows: [number, number][] = [];
  if (norm.length >= minLines) {
    const hashes = norm.map(line => line.length === 0 ? 0 : Number(Bun.hash.wyhash(line) & 0xffffffffn) || 1);
    let nonEmpty = 0;
    for (let j = 0; j < minLines; j++) if (hashes[j] !== 0) nonEmpty++;
    const minNonEmpty = Math.min(10, Math.ceil(minLines / 3));
    for (let i = 0; i <= norm.length - minLines; i++) {
      if (i > 0) { if (hashes[i - 1] !== 0) nonEmpty--; if (hashes[i + minLines - 1] !== 0) nonEmpty++; }
      if (nonEmpty < minNonEmpty) continue;
      let h1 = 2166136261 | 0, h2 = 0x9e3779b9 | 0;
      for (let j = i; j < i + minLines; j++) {
        const v = hashes[j]!;
        h1 = Math.imul(h1 ^ v, 16777619);
        h2 = Math.imul(h2 + v, 0x85ebca6b);
      }
      windows.push([i, (h1 >>> 0) * 0x200000 + (h2 >>> 11)]);
    }
  }
  const value: BlobScan = { norm, windows };
  try {
    const transpiler = new Bun.Transpiler({ loader: file.endsWith('x') ? 'tsx' : 'ts' });
    value.scan = transpiler.scan(text.replace(/^#![^\n]*(?:\n|$)/, ''));
  } catch (error) {
    const at = error as { message?: string; errors?: readonly { message?: string }[] };
    value.error = at.errors?.[0]?.message ?? at.message ?? String(error);
  }
  if (cache) {
    if (path) {
      const tmp = `${path}.${randomUUID()}.tmp`;
      try {
        mkdirSync(join(path, '..'), { recursive: true });
        const payload = JSON.stringify({ key, version: COUNTER_VERSION, value });
        writeFileSync(tmp, JSON.stringify({ payload, checksum: createHash('sha256').update(payload).digest('hex') }));
        renameSync(tmp, path);
      } catch { try { unlinkSync(tmp); } catch { /* nothing to remove */ } }
    }
  }
  return value;
}


function cachedMainScan(files: Map<string, string>, minLines: number): ScanResult {
  // The result is tree-wide: duplicate and import relationships cannot be cached as independent counts.
  const key = createHash('sha256').update(JSON.stringify([COUNTER_VERSION, minLines, [...files]])).digest('hex');
  let dir: string;
  try {
    const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
    dir = join(effectiveInstanceRoot(), 'cache', 'quality-main');
  } catch { return scanCopiesAndDeadCode(files, minLines, true); }
  const path = join(dir, `${key}.json`);
  const read = (): ScanResult | undefined => {
    try {
      const envelope = JSON.parse(readFileSync(path, 'utf8')) as { payload: string; checksum: string };
      if (typeof envelope.payload !== 'string' || createHash('sha256').update(envelope.payload).digest('hex') !== envelope.checksum) return;
      const data = JSON.parse(envelope.payload);
      if (data.version !== COUNTER_VERSION || data.key !== key || !Array.isArray(data.duplicatesBySig) ||
          !Number.isSafeInteger(data.duplicateCount) || data.duplicateCount < 0 || !Array.isArray(data.unusedExports) || !Array.isArray(data.unparsed)) return;
      // A checksum detects truncated and accidentally damaged cache files before deserializing maps.
      return { duplicatesBySig: new Map(data.duplicatesBySig), duplicateCount: data.duplicateCount,
        unusedExports: data.unusedExports, unparsed: new Map(data.unparsed) };
    } catch { return; }
  };
  let release: (() => void) | undefined;
  try {
    mkdirSync(dir, { recursive: true });
    const { acquireLockSync } = require('../../storage/file-lock.js') as typeof import('../../storage/file-lock.js');
    release = acquireLockSync(`${path}.lock`, { staleMs: 3600_000, breakDeadHolder: true, retryBusyMs: 50, maxTries: 36_000 });
  } catch { return scanCopiesAndDeadCode(files, minLines, true); }
  try {
    const cached = read();
    if (cached) return cached;
    const scan = scanCopiesAndDeadCode(files, minLines, true);
    const payload = JSON.stringify({ version: COUNTER_VERSION, key, duplicatesBySig: [...scan.duplicatesBySig],
      duplicateCount: scan.duplicateCount, unusedExports: scan.unusedExports, unparsed: [...scan.unparsed] });
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ payload, checksum: createHash('sha256').update(payload).digest('hex') }));
      renameSync(tmp, path);
    } catch { try { unlinkSync(tmp); } catch { /* no temporary file */ } }
    return scan;
  } finally { release(); }
}

/**
 * Compare current working tree against baseRef (default origin/main) for duplicate blocks >= 30 lines
 * and unused exports, excluding generated files via an explicit exclusion list.
 */
export function compareCopiesAndDeadCode(cwd: string, options: CompareOptions = {}): CopiesAndDeadCodeComparison {
  const minLines = options.minLines ?? 30;
  const excludedPatterns = options.exclude ?? GENERATED_FILE_EXCLUSIONS;
  const baseRef = options.baseRef ?? 'origin/main';
  try {
    if (!Number.isSafeInteger(minLines) || minLines < 1) throw new Error(`Invalid minLines: ${minLines}`);
    const root = resolve(cwd, git(cwd, ['rev-parse', '--show-toplevel']).trim());
    const baseCommit = git(root, ['rev-parse', '--verify', `${baseRef}^{commit}`]).trim();
    if (!/^[a-f0-9]{40}$/i.test(baseCommit)) throw new Error(`Unavailable base commit for ${baseRef}`);
    const globs = excludedPatterns.map((pattern) => new Bun.Glob(pattern));

    let mainFiles: Map<string, string> | undefined = loadMainFiles(root, baseCommit, globs);
    const mainFilePaths = new Set(mainFiles.keys());
    const mainScan = cachedMainScan(mainFiles, minLines);
    const brokenText = new Map([...mainScan.unparsed.keys()].map((f) => [f, mainFiles!.get(f)!] as const));
    mainFiles = undefined;
    let headFiles: Map<string, string> | undefined = loadHeadFiles(root, globs);
    const headScan = scanCopiesAndDeadCode(headFiles, minLines, true);
    headFiles = undefined;
    // ONE-BROKEN-FILE-STOPS-ONE-PR (12-26: one scene of main did not parse, and 17 of 17 full checks were red for it). What main cannot read either is
    // left out on both sides. A file that only this tree cannot read is this change's own fault: it is named, and the check fails closed.
    for (const [file, why] of headScan.unparsed) if (!mainScan.unparsed.has(file)) throw new Error(`${file} does not parse: ${why}`);
    if (mainScan.unparsed.size) {
      // what such a file uses is not known, so an export may look unused on one side only: those names are not counted
      const skip = new Set([...mainScan.unparsed.keys()]), text = [...skip].map((f) => brokenText.get(f) ?? '').join('\n');
      const known = (e: UnusedExport) => !skip.has(e.file) && !new RegExp(`\\b${e.name.replace(/[$]/g, '\\$')}\\b`).test(text);
      mainScan.unusedExports = mainScan.unusedExports.filter(known);
      headScan.unusedExports = headScan.unusedExports.filter(known);
    }
    const changedFiles = new Set(
      git(root, ['diff', '--name-only', '-z', baseCommit]).split('\0').filter(Boolean).map((p) => p.split(sep).join('/')),
    );

    const addedDuplicates: DuplicateBlock[] = [];
    for (const [sig, headLocs] of headScan.duplicatesBySig) {
      const mainLocs = mainScan.duplicatesBySig.get(sig) ?? [];
      const mainCount = Math.max(0, mainLocs.length - 1);
      const headCount = Math.max(0, headLocs.length - 1);
      const delta = headCount - mainCount;
      if (delta <= 0) continue;

      const mainLocKeys = new Set(mainLocs.map((l) => `${l.file}:${l.startLine}-${l.endLine}`));
      const newLocs = headLocs
        .filter((l) => !mainLocKeys.has(`${l.file}:${l.startLine}-${l.endLine}`))
        .sort((a, b) => {
          const aNew = !mainFilePaths.has(a.file) || changedFiles.has(a.file) ? 0 : 1;
          const bNew = !mainFilePaths.has(b.file) || changedFiles.has(b.file) ? 0 : 1;
          return aNew - bNew;
        });
      const anchor = mainLocs[0] ?? headLocs.find((l) => mainFilePaths.has(l.file) && !changedFiles.has(l.file)) ?? headLocs[0]!;
      const candidates = newLocs.length >= delta ? newLocs : headLocs.slice(1);
      for (let i = 0; i < delta; i++) {
        const loc = candidates[i] ?? headLocs[i + 1] ?? headLocs[0]!;
        const other = anchor === loc ? (headLocs.find((l) => l !== loc) ?? loc) : anchor;
        addedDuplicates.push({
          name: loc.name,
          file: loc.file,
          startLine: loc.startLine,
          endLine: loc.endLine,
          lines: loc.endLine - loc.startLine + 1,
          otherFile: other.file,
          otherStartLine: other.startLine,
          otherEndLine: other.endLine,
          signature: sig,
        });
      }
    }
    addedDuplicates.sort(
      (a, b) =>
        a.file.localeCompare(b.file) ||
        a.startLine - b.startLine ||
        a.name.localeCompare(b.name) ||
        a.otherFile.localeCompare(b.otherFile) ||
        a.otherStartLine - b.otherStartLine,
    );

    const mainUnusedKeys = new Set(mainScan.unusedExports.map((e) => `${e.file}::${e.name}`));
    const addedUnusedExports = headScan.unusedExports.filter((e) => !mainUnusedKeys.has(`${e.file}::${e.name}`));

    const mainCounts: QualityCounts = {
      duplicates: mainScan.duplicateCount,
      unusedExports: mainScan.unusedExports.length,
      total: mainScan.duplicateCount + mainScan.unusedExports.length,
    };
    const headCounts: QualityCounts = {
      duplicates: headScan.duplicateCount,
      unusedExports: headScan.unusedExports.length,
      total: headScan.duplicateCount + headScan.unusedExports.length,
    };
    const totalIncreased =
      headCounts.duplicates > mainCounts.duplicates ||
      headCounts.unusedExports > mainCounts.unusedExports ||
      headCounts.total > mainCounts.total;
    const ok = addedDuplicates.length === 0 && addedUnusedExports.length === 0 && !totalIncreased;

    const reportLines: string[] = [];
    for (const d of addedDuplicates) {
      reportLines.push(
        `New duplicate block (${d.lines} lines): ${d.name} at ${d.file}:${d.startLine}-${d.endLine} (duplicates ${d.otherFile}:${d.otherStartLine}-${d.otherEndLine})`,
      );
    }
    for (const u of addedUnusedExports) {
      reportLines.push(`New unused export: ${u.name} at ${u.file}:${u.line}`);
    }
    if (totalIncreased) {
      reportLines.push(
        `Main total increased: duplicates ${mainCounts.duplicates} -> ${headCounts.duplicates}, unusedExports ${mainCounts.unusedExports} -> ${headCounts.unusedExports}, total ${mainCounts.total} -> ${headCounts.total}`,
      );
    }

    return {
      kind: 'measured',
      baseCommit,
      minLines,
      excludedPatterns,
      main: mainCounts,
      head: headCounts,
      addedDuplicates,
      addedUnusedExports,
      totalIncreased,
      unparsedOnMain: [...mainScan.unparsed].map(([file, why]) => ({ file, why })),
      ok,
      reportLines,
    };
  } catch (error) {
    return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  }
}

if (import.meta.main) {
  const result = compareCopiesAndDeadCode(process.cwd());
  if (result.kind === 'unavailable') {
    console.error(`Copies and dead code check unavailable: ${result.reason}`);
    process.exitCode = 2;
  } else {
    console.log(
      `Copies and dead code: duplicates ${result.main.duplicates} -> ${result.head.duplicates}, unusedExports ${result.main.unusedExports} -> ${result.head.unusedExports}, total ${result.main.total} -> ${result.head.total}`,
    );
    for (const line of result.reportLines) console.log(line);
    process.exitCode = result.ok ? 0 : 1;
  }
}
