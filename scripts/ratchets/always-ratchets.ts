/**
 * Single-definition always-ratchets resolver (PREGATE-LIGHT-RATCHET-PARITY).
 *
 * Reads `graphs/policies/always-ratchets.yaml` so both `pregate --light`
 * (`seat-state/RES/tools/pregate.py`) and land-time `RATCHET_PREFLIGHT`
 * (`seat-state/OP/tools/enqueue-ratchet-remote.sh`) execute the exact same
 * ratchet test set.
 *
 * Usage:
 *   bun scripts/ratchets/always-ratchets.ts --list      # resolved repo-relative test files
 *   bun scripts/ratchets/always-ratchets.ts --list --before-push  # the part of them a body runs on its own commit (before_push:)
 *   bun scripts/ratchets/always-ratchets.ts --patterns  # raw policy entries
 *   bun scripts/ratchets/always-ratchets.ts --json      # structured policy + resolved files
 *   bun scripts/ratchets/always-ratchets.ts --per-test-timeout-ms  # bun --timeout for the suite (pregate-light.yaml)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, posix, resolve } from 'node:path';

export const ALWAYS_RATCHETS_POLICY_PATH = 'graphs/policies/always-ratchets.yaml';
const ENTRY_RE = /^[A-Za-z0-9_.*\/-]+\.(?:test|spec)\.tsx?$/;
const FILE_RE = /^[A-Za-z0-9_./-]+\.(?:test|spec)\.tsx?$/;

function stripInlineComment(raw: string): string {
  let quote: '"' | "'" | '' = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function validatePatternEntry(entry: string): string {
  if (!entry || entry.startsWith('-') || isAbsolute(entry) || entry.includes('\\')) {
    throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: invalid pattern ${JSON.stringify(entry)}`);
  }
  const parts = entry.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p === '.git' || p === 'node_modules')) {
    throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: unsafe path segment in ${JSON.stringify(entry)}`);
  }
  // Wildcards are supported in the filename segment only (no `**` or directory globs).
  if (parts.slice(0, -1).some((p) => p.includes('*')) || entry.includes('**')) {
    throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: unsupported glob syntax in ${JSON.stringify(entry)}`);
  }
  if (!ENTRY_RE.test(entry)) {
    throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: entry must be a repo-relative test file or filename glob (${entry})`);
  }
  return entry;
}

export function parseAlwaysRatchetsPolicy(yamlText: string): string[] {
  let schema: number | null = null;
  let inTests = false;
  const patterns: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const stripped = stripInlineComment(rawLine);
    if (!stripped) continue;
    if (!/^\s/.test(rawLine)) {
      const schemaMatch = /^schema:\s*(\d+)$/.exec(stripped);
      if (schemaMatch) {
        schema = Number(schemaMatch[1]);
        inTests = false;
        continue;
      }
      if (stripped === 'tests:') {
        inTests = true;
        continue;
      }
      inTests = false;
      continue;
    }
    if (inTests) {
      const itemMatch = /^\s*-\s+(.+)$/.exec(rawLine);
      if (!itemMatch) {
        throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: malformed tests entry ${JSON.stringify(rawLine)}`);
      }
      const value = validatePatternEntry(unquoteScalar(stripInlineComment(itemMatch[1]!)));
      if (seen.has(value)) {
        throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: duplicate pattern ${value}`);
      }
      seen.add(value);
      patterns.push(value);
    }
  }

  if (schema !== 1) {
    throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: expected schema: 1, got ${String(schema)}`);
  }
  if (patterns.length === 0) {
    throw new Error('ALWAYS_RATCHETS_POLICY_INVALID: tests list is empty');
  }
  return patterns;
}

/** BODY-RUNS-THE-REFUSING-RATCHETS (12-31): the files of the suite that a body runs on its own commit before the fleet ships it —
 *  the `before_push:` list of the same policy file. Each entry is one file (no glob) and must be one of the suite's own files, so
 *  the server's step always runs what the body ran. No such list (an older checkout) = an empty one. */
export function parseBeforePushPolicy(yamlText: string): string[] {
  let inList = false;
  const files: string[] = [];
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const stripped = stripInlineComment(rawLine);
    if (!stripped) continue;
    if (!/^\s/.test(rawLine)) { inList = stripped === 'before_push:'; continue; }
    if (!inList) continue;
    const itemMatch = /^\s*-\s+(.+)$/.exec(rawLine);
    if (!itemMatch) throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: malformed before_push entry ${JSON.stringify(rawLine)}`);
    const value = validatePatternEntry(unquoteScalar(stripInlineComment(itemMatch[1]!)));
    if (!FILE_RE.test(value)) throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: before_push takes one file per entry, no glob (${value})`);
    if (files.includes(value)) throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: duplicate before_push entry ${value}`);
    files.push(value);
  }
  return files;
}

/** The before-push files of a checkout, in the order of the policy. A file that the suite does not run is refused: the list is a
 *  part of the suite, never a second one. */
export function resolveBeforePushTests(repoRoot: string): string[] {
  const policyFile = join(repoRoot, ALWAYS_RATCHETS_POLICY_PATH);
  let text: string;
  try { text = readFileSync(policyFile, 'utf8'); }
  catch (error) { throw new Error(`ALWAYS_RATCHETS_POLICY_MISSING: ${ALWAYS_RATCHETS_POLICY_PATH} (${error instanceof Error ? error.message : String(error)})`); }
  const files = parseBeforePushPolicy(text);
  if (!files.length) return [];
  const suite = new Set(resolveAlwaysRatchetTests(repoRoot, parseAlwaysRatchetsPolicy(text)));
  const outside = files.filter(f => !suite.has(f));
  if (outside.length) throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: before_push names files the suite does not run: ${outside.join(', ')}`);
  return files;
}

export function loadAlwaysRatchetPatterns(repoRoot: string): string[] {
  const policyFile = join(repoRoot, ALWAYS_RATCHETS_POLICY_PATH);
  let text: string;
  try {
    text = readFileSync(policyFile, 'utf8');
  } catch (error) {
    throw new Error(`ALWAYS_RATCHETS_POLICY_MISSING: ${ALWAYS_RATCHETS_POLICY_PATH} (${error instanceof Error ? error.message : String(error)})`);
  }
  return parseAlwaysRatchetsPolicy(text);
}

export const PREGATE_LIGHT_POLICY_PATH = 'graphs/policies/pregate-light.yaml';

/** PREGATE-LIGHT-RATCHET-PARITY (12-17): the per-test ceiling every runner of this suite passes to bun (`--timeout`) —
 *  `ratchet.per_test_timeout_sec` of graphs/policies/pregate-light.yaml (the value gate-desk already reads). Without it a
 *  loaded gate host turns a 7–18 s full-tree ratchet into a bun-default 5 s false RED (12-17 msb1 scene). */
export function loadRatchetPerTestTimeoutMs(repoRoot: string): number {
  let text: string;
  try {
    text = readFileSync(join(repoRoot, PREGATE_LIGHT_POLICY_PATH), 'utf8');
  } catch (error) {
    throw new Error(`ALWAYS_RATCHETS_POLICY_MISSING: ${PREGATE_LIGHT_POLICY_PATH} (${error instanceof Error ? error.message : String(error)})`);
  }
  let inRatchet = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = stripInlineComment(raw);
    if (!line) continue;
    if (!/^\s/.test(raw)) { inRatchet = line === 'ratchet:'; continue; }
    const m = inRatchet ? /^per_test_timeout_sec:\s*(\d+)$/.exec(line) : null;
    if (m && Number(m[1]) >= 1) return Number(m[1]) * 1000;
  }
  throw new Error(`ALWAYS_RATCHETS_POLICY_INVALID: ${PREGATE_LIGHT_POLICY_PATH} ratchet.per_test_timeout_sec missing`);
}

function globBaseToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return new RegExp(`^${escaped}$`);
}

function assertRegularFileInsideRoot(repoRootReal: string, relPath: string): void {
  if (!FILE_RE.test(relPath)) {
    throw new Error(`ALWAYS_RATCHET_PATH_INVALID: ${relPath}`);
  }
  const abs = join(repoRootReal, relPath);
  const st = lstatSync(abs);
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new Error(`ALWAYS_RATCHET_NOT_REGULAR_FILE: ${relPath}`);
  }
  const real = realpathSync(abs);
  if (!real.startsWith(`${repoRootReal}/`)) {
    throw new Error(`ALWAYS_RATCHET_ESCAPES_REPO: ${relPath}`);
  }
}

export function resolveAlwaysRatchetTests(repoRoot: string, patterns?: readonly string[]): string[] {
  const rootReal = realpathSync(resolve(repoRoot));
  const specs = patterns ? patterns.map(validatePatternEntry) : loadAlwaysRatchetPatterns(rootReal);
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const spec of specs) {
    if (!spec.includes('*')) {
      try {
        assertRegularFileInsideRoot(rootReal, spec);
      } catch (error) {
        throw new Error(`ALWAYS_RATCHET_PATTERN_UNMATCHED:${spec} (${error instanceof Error ? error.message : String(error)})`);
      }
      if (!seen.has(spec)) {
        seen.add(spec);
        resolved.push(spec);
      }
      continue;
    }

    const dirRel = posix.dirname(spec);
    const baseGlob = posix.basename(spec);
    const dirAbs = join(rootReal, dirRel);
    const matcher = globBaseToRegExp(baseGlob);
    let entries: string[];
    try {
      entries = readdirSync(dirAbs).sort();
    } catch {
      throw new Error(`ALWAYS_RATCHET_PATTERN_UNMATCHED:${spec}`);
    }
    const matched: string[] = [];
    for (const name of entries) {
      if (!matcher.test(name)) continue;
      const rel = dirRel === '.' ? name : `${dirRel}/${name}`;
      const abs = join(rootReal, rel);
      const st = lstatSync(abs);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      assertRegularFileInsideRoot(rootReal, rel);
      matched.push(rel);
    }
    if (matched.length === 0) {
      throw new Error(`ALWAYS_RATCHET_PATTERN_UNMATCHED:${spec}`);
    }
    for (const rel of matched) {
      if (!seen.has(rel)) {
        seen.add(rel);
        resolved.push(rel);
      }
    }
  }

  return resolved;
}

// The worker has already merged the train into its pinned main. Read that tree,
// including every car, even when only the lead PR number reached the worker.
function combinedTests(root: string, base?: string, head?: string): string[] {
  if (!base || !head || ![base, head].every(v => /^[a-f0-9]{40}$/i.test(v))) throw new Error('missing train revisions');
  if (base === head) return []; // bare-main diagnostic probe
  const files = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD', '--'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (!files.length) throw new Error('empty combined diff');
  const groups = Bun.YAML.parse(readFileSync(join(root, 'graphs/policies/land-train-suites.yaml'), 'utf8'));
  const list = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.every(v => typeof v === 'string' && v.trim());
  if (!Array.isArray(groups) || !groups.length) throw new Error('empty train suite policy');
  // Include deleted paths so the last deletion still selects its tests.
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity })
    .split('\0').filter(Boolean).concat(files);
  const selected = new Set<string>();
  for (const group of groups) {
    if (!list(group?.inputs) || !list(group?.tests)) throw new Error('invalid train suite group');
    // Validate even dormant groups and inputs after the first match.
    const tests = resolveAlwaysRatchetTests(root, group.tests);
    let affected = false;
    for (const pattern of group.inputs) {
      if (!/^[a-zA-Z0-9_./*-]+$/.test(pattern) || pattern.startsWith('-') ||
          pattern.split('/').some((part: string) => !part || ['.', '..', '.git', 'node_modules'].includes(part) ||
            (part.includes('**') && part !== '**')))
        throw new Error(`invalid train input: ${pattern}`);
      const glob = new Bun.Glob(pattern);
      if (!tracked.some(file => glob.match(file))) throw new Error(`unmatched train input: ${pattern}`);
      if (files.some(file => glob.match(file))) affected = true;
    }
    if (affected) for (const test of tests) selected.add(test);
  }
  // Supervisor modules also have focused tests outside the shared policy suites.
  for (const file of files) {
    if (!file.startsWith('src/ux-sim/sim-world/supervisors/') || !file.endsWith('.ts')) continue;
    const stem = file.replace(/(?:\.sim)?(?:\.test)?\.ts$/, '');
    for (const test of [stem + '.test.ts', stem + '.sim.test.ts']) {
      if (existsSync(join(root, test))) selected.add(test);
    }
  }
  return resolveAlwaysRatchetTests(root, [...selected]);
}

export function runAlwaysRatchetsCli(
  argv: readonly string[],
  repoRoot = resolve(import.meta.dir, '../..'),
  io: { log: (line: string) => void; error: (line: string) => void } = console,
): number {
  const mode = argv[0] ?? '--list';
  try {
    if (mode === '--per-test-timeout-ms') {
      io.log(String(loadRatchetPerTestTimeoutMs(repoRoot)));
      return 0;
    }
    const patterns = loadAlwaysRatchetPatterns(repoRoot);
    if (mode === '--patterns') {
      for (const p of patterns) io.log(p);
      return 0;
    }
    if (mode === '--list' && argv[1] === '--before-push') {
      for (const t of resolveBeforePushTests(repoRoot)) io.log(t);
      return 0;
    }
    const tests = resolveAlwaysRatchetTests(repoRoot, patterns);
    if (mode === '--list') {
      const extra = argv[1] === '--combined' ? combinedTests(repoRoot, argv[2], argv[3]) : [];
      for (const t of new Set([...tests, ...extra])) io.log(t);
      return 0;
    }
    if (mode === '--json') {
      io.log(JSON.stringify({ schema: 1, source: ALWAYS_RATCHETS_POLICY_PATH, patterns, tests }, null, 2));
      return 0;
    }
    io.error(`unknown option: ${mode} (expected --list | --patterns | --json | --per-test-timeout-ms)`);
    return 2;
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = runAlwaysRatchetsCli(process.argv.slice(2));
}
