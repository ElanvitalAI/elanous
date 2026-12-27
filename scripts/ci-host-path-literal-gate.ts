/**
 * Host path literal gate (HOST-PATH-LITERALS-TO-CFG · 대표 12-13 19:5x «리터럴 박히지 않도록 · CFG 등으로 지정되게»).
 *
 * S: the land ledger carried the office HQ literal (`<mac home>/elanous-hq/latest`); on the Linux DR HQ every review round failed
 *    «without a reason» until a hand-made symlink. Scripts and code that bake a host home in are the same bug waiting for a move.
 * A: operational paths come from kit/host-paths (`${hq.root}` · `${state.root}` · `~` · config `paths.*`). This gate fails a NEW
 *    home-shaped literal (`/Users/<u>/…` · `/home/<u>/…`) on a code line; existing debt is the allowlist below (goal: 0 rows).
 *
 *   bun run scripts/ci-host-path-literal-gate.ts            # check (new literal → exit 1)
 *   bun run scripts/ci-host-path-literal-gate.ts --update   # re-snapshot after moving callers to kit/host-paths (refuses any growth)
 *   bun run scripts/ci-host-path-literal-gate.ts --update --init   # first snapshot only (no allowlist file yet)
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const BASELINE_FILE = 'scripts/host-path-literal-baseline.txt';
const SCAN_DIRS = ['src', 'scripts', 'graphs', 'bin'] as const;
const EXT = /\.(?:ts|mjs|js|sh|ya?ml)$/;
const SKIP_FILE = /\.(?:test|spec)\.(?:ts|mjs|js)$/;
const SKIP_DIR = new Set(['node_modules', 'fixtures', '__fixtures__', 'dist', 'out']);

/** Simulation scenarios and their fixture data deliberately contain synthetic host paths. */
function isSimulationFixture(rel: string): boolean {
  return rel.startsWith('src/ux-sim/sim-world/')
    || rel.startsWith('src/ux-sim/worlds/packs/')
    || rel.endsWith('.sim.fixtures.ts');
}

/** A home-shaped absolute path that starts a path token — the home itself counts too (`'/home/<u>'` · `"/Users/<u>"`). */
const HOME_LITERAL = /(?<![\w./~$-])\/(?:Users|home)\/[A-Za-z0-9_][A-Za-z0-9_.-]*(?=\/|['"`\s|:;,)\]}]|$)/g;

type Hit = { lineNumber: number; line: string };

/** Comment-only lines are history, not behaviour — they are not counted. */
export function isCommentOnlyLine(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('#') || t.startsWith('*') || t.startsWith('/*');
}

export function scanHostPathSource(source: string): Hit[] {
  const out: Hit[] = [];
  source.split('\n').forEach((line, i) => {
    if (isCommentOnlyLine(line)) return;
    // One hit per literal (not per line) — a second literal on an allowlisted line is growth too.
    for (const _ of line.matchAll(HOME_LITERAL)) out.push({ lineNumber: i + 1, line: line.trim().slice(0, 160) });
  });
  return out;
}

export function scanHostPaths(root = ROOT): Map<string, Hit[]> {
  const entries = new Map<string, Hit[]>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIP_DIR.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (isSimulationFixture(relative(root, path))) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && EXT.test(entry.name) && !SKIP_FILE.test(entry.name)) {
        const hits = scanHostPathSource(readFileSync(path, 'utf8'));
        if (hits.length) entries.set(relative(root, path), hits);
      }
    }
  };
  for (const d of SCAN_DIRS) if (existsSync(join(root, d))) walk(join(root, d));
  return entries;
}

/** Only the changed files (the self gate's argv) — same rules as the whole-tree walk. */
export function scanChangedHostPaths(root: string, files: readonly string[]): Map<string, Hit[]> {
  const entries = new Map<string, Hit[]>();
  for (const f of files) {
    const rel = f.replace(/^\.\//, '');
    const top = rel.split('/')[0] ?? '';
    if (!(SCAN_DIRS as readonly string[]).includes(top) || !EXT.test(rel) || SKIP_FILE.test(rel) || isSimulationFixture(rel)) continue;
    if (rel.split('/').some(seg => SKIP_DIR.has(seg))) continue;
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    const hits = scanHostPathSource(readFileSync(abs, 'utf8'));
    if (hits.length) entries.set(rel, hits);
  }
  return entries;
}

export function readHostPathBaseline(text: string): Map<string, number> {
  const baseline = new Map<string, number>();
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const m = /^(\d+)\t(\S+)$/.exec(line);
    if (!m) throw new Error(`Invalid host path baseline row: ${line}`);
    baseline.set(m[2]!, Number(m[1]));
  }
  return baseline;
}

export function renderHostPathBaseline(entries: Map<string, number>): string {
  const total = [...entries.values()].reduce((s, n) => s + n, 0);
  return [
    '# Host path literal allowlist (HOST-PATH-LITERALS-TO-CFG): code lines with a home-shaped literal, per file. Goal: 0 rows.',
    '# New files and increases fail. Move the caller to src/kit/host-paths (token · config paths.*), then --update.',
    `# total=${total} files=${entries.size}`,
    ...[...entries].sort(([a], [b]) => a.localeCompare(b)).map(([f, n]) => `${n}\t${f}`),
    '',
  ].join('\n');
}

export type HostPathGateIo = {
  args?: readonly string[];
  cwd?: string;
  scan?: () => Map<string, Hit[]>;
  loadBaseline?: () => Map<string, number>;
  writeBaseline?: (entries: Map<string, number>) => void;
  log?: (message: string) => void;
  error?: (message: string) => void;
};

function loadBaselineFrom(root: string, io: HostPathGateIo): Map<string, number> {
  return (io.loadBaseline ?? (() => {
    const p = join(root, BASELINE_FILE);
    return existsSync(p) ? readHostPathBaseline(readFileSync(p, 'utf8')) : new Map<string, number>();
  }))();
}

/** 0 = pass · 1 = a new literal (or a file over its allowlist count). */
export function runHostPathLiteralGate(io: HostPathGateIo = {}): number {
  const root = io.cwd ?? ROOT;
  const log = io.log ?? console.log;
  const error = io.error ?? console.error;
  const changedAt = io.args?.indexOf('--changed-files') ?? -1;
  const changed = changedAt >= 0 ? io.args!.slice(changedAt + 1).filter(a => !a.startsWith('--')) : null;
  const scanned = (io.scan ?? (() => changed ? scanChangedHostPaths(root, changed) : scanHostPaths(root)))();
  const counts = new Map([...scanned].map(([f, hits]) => [f, hits.length] as const));
  if (io.args?.includes('--update')) {
    if (changed) { error('host-path-literal-gate: --update needs the whole tree (drop --changed-files)'); return 1; }
    if (!io.args.includes('--init')) {
      // The allowlist only shrinks: a re-snapshot never admits a new file or a higher count (terra r1 · #46036).
      const prev = loadBaselineFrom(root, io);
      const grown = [...counts].filter(([f, n]) => n > (prev.get(f) ?? 0)).map(([f, n]) => `${f}: ${n} > allowlist ${prev.get(f) ?? 0}`);
      if (grown.length) {
        error('host-path-literal-gate: --update refused — the allowlist only shrinks; move these to src/kit/host-paths first:');
        for (const g of grown) error(`  ${g}`);
        return 1;
      }
    }
    (io.writeBaseline ?? ((e) => writeFileSync(join(root, BASELINE_FILE), renderHostPathBaseline(e))))(counts);
    log(`host-path-literal-gate: baseline updated — ${counts.size} files`);
    return 0;
  }
  const baseline = loadBaselineFrom(root, io);
  const over: string[] = [];
  for (const [file, hits] of scanned) {
    const allowed = baseline.get(file) ?? 0;
    if (hits.length > allowed) {
      over.push(`${file}: ${hits.length} > allowlist ${allowed}`);
      for (const h of hits) over.push(`  ${file}:${h.lineNumber}  ${h.line}`);
    }
  }
  if (over.length) {
    error('host-path-literal-gate: a host home literal was added — resolve it with src/kit/host-paths (`${hq.root}` · `${state.root}` · `~` · config paths.*):');
    for (const l of over) error(l);
    return 1;
  }
  if (changed) return 0; // changed-files mode (self gate) is silent on pass — failures above name the line
  const shrunk = [...baseline].filter(([f, n]) => (counts.get(f) ?? 0) < n).length;
  log(`host-path-literal-gate: PASS — ${counts.size} allowlisted files${shrunk ? ` · ${shrunk} shrank (run --update)` : ''}`);
  return 0;
}

if (import.meta.main) process.exit(runHostPathLiteralGate({ args: process.argv.slice(2) }));
