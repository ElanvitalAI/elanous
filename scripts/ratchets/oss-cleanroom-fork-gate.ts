import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Case-insensitive non-public source marker forbidden in product files under src/ and apps/. */
export const FORBIDDEN_FORK_MARKER = ['claude', 'code', 'fork'].join('-');
export const PRODUCT_SCAN_ROOTS = ['src', 'apps'] as const;
export const PROVENANCE_RECORD_RELATIVE_PATH = 'docs/OSS-CLEANROOM-CLAUDE-CODE-FORK-PROVENANCE.md';
// not-policy: exact historical count of product files carrying the marker at commit 5b0beaffc9~1.
export const HISTORICAL_FORK_PRODUCT_COUNT = 56;

/** SimKit pack/expect metadata files whose scene identifier is the cell ID itself. */
export const SIMKIT_SCENE_METADATA_PATHS = new Set<string>([
  'src/ux-sim/worlds/packs/ops/oss-cleanroom-claude-code-fork.yaml',
  'src/ux-sim/worlds/expect/ops/oss-cleanroom-claude-code-fork.json',
]);

export const VALID_PROVENANCE_RESOLUTIONS = new Set<string>([
  'independent-authorship-provenance',
  'clean-room-rewrite',
  'removed-unused',
  'licensed-replacement',
  'example-path-cleanup',
]);

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'out', 'dist', '.elanous-test']);
const TEST_OR_SPEC_FILE = /\.(?:test|spec)\.[^./]+$/iu;

export interface ForkTraceHit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export interface ProvenanceRecordEntry {
  readonly file: string;
  readonly resolution: string;
  readonly pr: string;
  readonly summary: string;
}

export interface ProvenanceValidationResult {
  readonly ok: boolean;
  readonly entries: readonly ProvenanceRecordEntry[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
  readonly duplicates: readonly string[];
}

export function isProductScanTarget(relPath: string): boolean {
  const normalized = relPath.split(sep).join('/');
  const inProductRoot = PRODUCT_SCAN_ROOTS.some((root) => normalized.startsWith(`${root}/`));
  if (!inProductRoot) return false;
  if (SIMKIT_SCENE_METADATA_PATHS.has(normalized)) return false;
  return !TEST_OR_SPEC_FILE.test(normalized);
}

/**
 * Recursively scan product files under `roots` (default `src` and `apps`) inside `rootDir`
 * for case-insensitive occurrences of the forbidden marker. Excludes `*.test.*`, `*.spec.*`,
 * and SimKit scene-ID registry metadata files.
 */
export function scanDirectoryForForkTraces(
  rootDir: string,
  roots: readonly string[] = PRODUCT_SCAN_ROOTS,
): ForkTraceHit[] {
  const hits: ForkTraceHit[] = [];
  const markerLower = FORBIDDEN_FORK_MARKER.toLowerCase();

  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (!st.isFile()) continue;
      const rel = relative(rootDir, full).split(sep).join('/');
      if (!isProductScanTarget(rel)) continue;
      const buf = readFileSync(full);
      if (buf.includes(0)) continue;
      const lines = buf.toString('utf8').split(/\r?\n/u);
      for (let idx = 0; idx < lines.length; idx += 1) {
        const lineText = lines[idx]!;
        if (lineText.toLowerCase().includes(markerLower)) {
          hits.push({ file: rel, line: idx + 1, text: lineText.trim() });
        }
      }
    }
  };

  for (const root of roots) {
    walk(join(rootDir, root));
  }
  return hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/**
 * Run `git grep -il` against tracked product files under `src/` and `apps/`,
 * matching the cleanroom done-when command directly.
 */
export function gitGrepProductForkTraces(repoDir: string): string[] {
  const exclusions = [
    ':!*.test.*',
    ':!*.spec.*',
    ...[...SIMKIT_SCENE_METADATA_PATHS].map((p) => `:!${p}`),
  ];
  const res = spawnSync(
    'git',
    ['grep', '-il', FORBIDDEN_FORK_MARKER, '--', 'src/', 'apps/', ...exclusions],
    { cwd: repoDir, encoding: 'utf8' },
  );
  if (res.error) throw res.error;
  if (res.status !== 0 && res.status !== 1) {
    throw new Error(`git grep failed (status=${res.status}): ${res.stderr}`);
  }
  return res.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
}

export function parseProvenanceRecord(markdown: string): ProvenanceRecordEntry[] {
  const entries: ProvenanceRecordEntry[] = [];
  for (const rawLine of markdown.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line.startsWith('|')) continue;
    const cells = line
      .slice(1, line.endsWith('|') ? -1 : undefined)
      .split('|')
      .map((c) => c.trim().replace(/^`|`$/g, ''));
    if (cells.length < 4) continue;
    const [file, resolution, pr, summary] = cells;
    if (!file || !resolution || !pr || !summary) continue;
    if (file === 'File' || file.startsWith('---')) continue;
    entries.push({ file, resolution, pr, summary });
  }
  return entries;
}

export function validateProvenanceRecord(
  markdown: string,
  expectedFiles?: readonly string[],
): ProvenanceValidationResult {
  const entries = parseProvenanceRecord(markdown);
  const seen = new Set<string>();
  const duplicates: string[] = [];
  const invalid: string[] = [];

  for (const entry of entries) {
    if (seen.has(entry.file)) duplicates.push(entry.file);
    seen.add(entry.file);
    if (!VALID_PROVENANCE_RESOLUTIONS.has(entry.resolution)) {
      invalid.push(`${entry.file}: invalid resolution "${entry.resolution}"`);
    }
    if (!entry.pr.startsWith('#')) {
      invalid.push(`${entry.file}: missing PR reference "${entry.pr}"`);
    }
    if (entry.summary.length < 10) {
      invalid.push(`${entry.file}: summary too short`);
    }
  }

  const missing = (expectedFiles ?? []).filter((f) => !seen.has(f));
  const ok = entries.length >= HISTORICAL_FORK_PRODUCT_COUNT && duplicates.length === 0 && invalid.length === 0 && missing.length === 0;
  return { ok, entries, missing, invalid, duplicates };
}
