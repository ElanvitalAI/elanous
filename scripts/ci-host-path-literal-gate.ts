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
import { existsSync, lstatSync, realpathSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { readResourceLedger, resourceLedgerPath } from '../src/resource-ledger/resource-ledger.js';
import { foldWorld } from '../src/resource-ledger/world-registry.js';
import { maskHostPathComments } from './host-path-comments.js';
import { HOST_SHAPES, hostPattern } from './ratchets/host-literals-new.js';
import { DEFAULT_HOSTS, DEFAULT_WARM_POOL_QUOTAS } from '../src/kit/resource-facts/defaults.js';
import { createHash } from 'node:crypto';
import { readWorldActors } from '../src/kit/resource-facts/facts.js';
import { roomViewMemoPath } from '../src/resource-ledger/room-view.js';

const ROOT = join(import.meta.dir, '..');
const BASELINE_FILE = 'scripts/host-path-literal-baseline.txt';
const SCAN_DIRS = ['src', 'scripts', 'graphs', 'bin'] as const;
const EXT = /\.(?:ts|mjs|js|sh|ya?ml)$/;
const SKIP_FILE = /\.(?:test|spec|test-fixture)\.(?:ts|mjs|js)$/;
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

export function scanHostPathSource(source: string, file = 'source.ts'): Hit[] {
  const out: Hit[] = [];
  HOME_LITERAL.lastIndex = 0;
  const hasLiteral = HOME_LITERAL.test(source);
  HOME_LITERAL.lastIndex = 0;
  if (!hasLiteral) return out;
  const original = source.split('\n');
  maskHostPathComments(source, file).split('\n').forEach((line, i) => {
    if (file === 'source.ts' && /^\s*#/.test(line)) return;
    // One hit per literal (not per line) — a second literal on an allowlisted line is growth too.
    for (const _ of line.matchAll(HOME_LITERAL)) out.push({ lineNumber: i + 1, line: original[i]!.trim().slice(0, 160) });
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
        const hits = scanHostPathSource(readFileSync(path, 'utf8'), path);
        if (hits.length) entries.set(relative(root, path), hits);
      }
    }
  };
  for (const d of SCAN_DIRS) if (existsSync(join(root, d))) walk(join(root, d));
  return entries;
}

/** Count occurrences matching the existing registered-name and host-shape vocabulary, not arbitrary DNS names. */
const METRIC_NAMES = [...DEFAULT_HOSTS.map(h => h.host), ...Object.keys(DEFAULT_WARM_POOL_QUOTAS)]
  .map(host => host.slice(host.lastIndexOf('@') + 1).toLowerCase())
  .filter(n => n.length >= 3 && /^[a-z0-9][a-z0-9-]*$/.test(n)).sort();
// Counts are comparable only with the same scope version and committed vocabulary.
const METRIC_PATTERN = hostPattern(METRIC_NAMES);
const METRIC_ID = `v9-${createHash('sha256').update(METRIC_PATTERN.source).digest('hex').slice(0, 12)}`;

type HostMetric = { pattern: RegExp; id: string };

function registryHostName(raw: string): string {
  let name = raw.slice(raw.lastIndexOf('@') + 1).toLowerCase();
  if (name.includes('://')) {
    try { name = new URL(name).hostname.toLowerCase(); }
    catch { throw new Error('invalid hostname in host registry'); }
  } else name = name.replace(/:\d+$/, '');
  if (!/^[a-z0-9][a-z0-9._-]{0,62}$/i.test(name)) throw new Error('invalid hostname in host registry');
  return name;
}

function liveHostMetric(): HostMetric {
  const ledger = process.env.RESOURCE_FACTS_LEDGER ?? resourceLedgerPath();
  if (!existsSync(ledger)) throw new Error(`Host registry ledger missing: ${ledger}`);
  const { actors, warning } = readWorldActors(ledger);
  if (!actors || warning) throw new Error(`Host registry unreadable: ${warning ?? 'unknown'}`);
  const names = new Set<string>();
  // The host actor owns the registry row when both host and VM actors exist.
  // Do not let a stale VM row resurrect a retired host or its old aliases.
  const rows = new Map<string, (typeof actors)[number]>();
  for (const actor of actors) {
    if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
    const host = actor.host ?? (actor.id.startsWith(`${actor.kind}:`) ? actor.id.slice(actor.kind.length + 1) : undefined);
    if (!host) throw new Error(`Host registry entry has no hostname: ${actor.id}`);
    const key = registryHostName(host);
    const previous = rows.get(key);
    if (!previous || (actor.kind === 'host' && previous.kind !== 'host')) rows.set(key, actor);
  }
  for (const actor of rows.values()) {
    if (!('registered' in actor) || actor.registered !== true || actor.meta?.registryState === 'retired' || actor.meta?.registryState === 'removed') continue;
    const host = actor.host ?? actor.id.slice(actor.kind.length + 1);
    const tags = Array.isArray(actor.meta?.tags) ? actor.meta.tags : [];
    const aliases = tags.filter((tag): tag is string => typeof tag === 'string' && tag.startsWith('cloud-name:')).map(tag => tag.slice('cloud-name:'.length));
    for (const raw of [host, ...aliases]) {
      const name = registryHostName(raw);
      const existing = name.match(METRIC_PATTERN);
      if (!existing || existing[0].length !== name.length) names.add(name);
    }
  }
  if (!names.size) return { pattern: METRIC_PATTERN, id: METRIC_ID };
  const literals = [...names].sort().map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const dynamic = `(?<![a-z0-9_-])(?:[a-z0-9-]+\\.)*(?:${literals.join('|')})(?![a-z0-9_.-])`;
  const pattern = new RegExp(`${dynamic}|${METRIC_PATTERN.source}`, 'i');
  return { pattern, id: `v4-${createHash('sha256').update(pattern.source).digest('hex').slice(0, 12)}` };
}

export function countHostNames(root = ROOT, pattern = liveHostMetric().pattern, ledgerPath?: string): number {
  if (!statSync(root).isDirectory()) throw new Error(`Not a directory: ${root}`);
  const all = new RegExp(pattern.source, `${pattern.flags}g`);
  const realRoot = realpathSync(root);
  const excludedTargets = new Set([
    join(realRoot, 'src/kit/resource-facts/defaults.ts'),
    join(realRoot, 'graphs/policies/host-registry.yaml'),
    ...(ledgerPath ? [resolve(ledgerPath)] : []),
  ].map(path => existsSync(path) ? realpathSync(path) : path));
  let count = 0;
  const files: string[] = [];
  const checks: Array<() => void> = [];
  const watch = (path: string, link = false): (() => void) => {
    const get = link ? lstatSync : statSync;
    const before = get(path);
    const check = () => {
      const after = get(path);
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
        || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error(`source changed during scan: ${path}`);
    };
    checks.push(check);
    return check;
  };
  watch(root);
  const walk = (dir: string): void => {
    watch(dir);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || SKIP_DIR.has(entry.name) || entry.name === 'testdata' || entry.name === 'vendor') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() || entry.isSymbolicLink()) files.push(relative(root, path).split('\\').join('/'));
    }
  };
  // Ignore generated and machine-local files in a checkout, while keeping new untracked source files visible.
  const listGitFiles = () => execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const gitFiles = existsSync(join(root, '.git')) ? listGitFiles() : undefined;
  if (gitFiles !== undefined) files.push(...gitFiles.split('\0').filter(Boolean));
  else walk(root);
  for (const rel of files) {
    if ((ledgerPath && [resolve(ledgerPath), resolve(roomViewMemoPath(ledgerPath))].includes(resolve(root, rel))) || isSimulationFixture(rel) || /^(?:docs|evidence|artifacts|graph-runs)\//.test(rel)
      || /(^|\/)(?:test|tests|__tests__|fixtures|__fixtures__|testdata|node_modules|vendor)\//.test(rel)
      || /\.(?:test|spec|test-fixture|sim\.fixtures)\.[^.]+$/i.test(rel)
      || (/\.(?:md|mdx|markdown|rst|adoc|txt)$/i.test(rel) && !rel.startsWith('.rules/') && !rel.startsWith('graphs/policies/'))
      || /\.(?:png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|mp4|zip|gz|lock)$/i.test(rel)
      || rel === 'src/kit/resource-facts/defaults.ts' || rel === 'graphs/policies/host-registry.yaml') continue;
    const path = join(root, rel);
    const entry = lstatSync(path);
    watch(path, true);
    const target = realpathSync(path);
    if (excludedTargets.has(target)) continue;
    const targetRel = relative(realRoot, target);
    if (targetRel === '..' || targetRel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(targetRel)) throw new Error(`source link escapes root: ${rel}`);
    if (entry.isSymbolicLink()) {
      const info = statSync(path);
      if (info.isDirectory()) {
        for (let parent = dirname(path); ; parent = dirname(parent)) {
          if (realpathSync(parent) === target) throw new Error(`cyclic source link: ${rel}`);
          if (resolve(parent) === resolve(root)) break;
        }
        walk(path);
        continue;
      }
      if (!info.isFile()) throw new Error(`unsupported special source link: ${rel}`);
    } else if (!entry.isFile()) continue;
    const checkFile = watch(path);
    const bytes = readFileSync(path);
    checkFile();
    const ps1 = /\.ps1$/i.test(rel);
    let source: string;
    if (ps1 && bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
      if ((bytes.length - 2) % 2 !== 0) throw new Error(`invalid UTF-16 PowerShell file: ${rel}`);
      const text = bytes.subarray(2);
      source = (bytes[0] === 0xfe ? Buffer.from(text).swap16() : text).toString('utf16le');
    } else {
      const sourceFile = /\.(?:[cm]?[jt]sx?|sh|bash|zsh|ps1|py|rb|go|rs|swift|java|kt|cs|c|h|cpp|hpp|ya?ml|toml|json|md|mdx|markdown|rst|adoc|txt)$/i.test(rel);
      if (bytes.includes(0)) {
        if (sourceFile) throw new Error(`unsupported source encoding: ${rel}`);
        continue;
      }
      if (sourceFile) {
        try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { throw new Error(`unsupported source encoding: ${rel}`); }
      } else source = bytes.toString('utf8');
    }
    if (pattern.test(source)) {
      const content = rel.startsWith('.rules/') || /\.(?:md|mdx|markdown|rst|adoc|txt)$/i.test(rel) ? source : maskHostPathComments(source, path);
      count += [...content.matchAll(all)].length;
    }
  }
  for (const check of checks) check();
  if (gitFiles !== undefined && listGitFiles() !== gitFiles) throw new Error('source file list changed during scan');
  return count;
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
    const hits = scanHostPathSource(readFileSync(abs, 'utf8'), rel);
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
  /** Resource ledger override for isolated worlds; the CLI uses RESOURCE_FACTS_LEDGER or the normal state root. */
  ledgerPath?: string;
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
    // ps1-encoding: not-ps1 host path baseline text file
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

export function runHostLiteralMetricsGate(io: HostPathGateIo = {}): number {
  if (!io.args?.includes('--changed-files')) {
    const log = io.log ?? console.log;
    const error = io.error ?? console.error;
    const root = io.cwd ?? ROOT;
    const ledger = io.ledgerPath ?? (process.env.RESOURCE_FACTS_LEDGER?.trim() || resourceLedgerPath());
    let pattern = METRIC_PATTERN;
    let metricId = METRIC_ID;
    try {
      // The registry is a world-actor ledger, not the host-registry.yaml schema. Never turn a missing ledger into an empty registry.
      const before = statSync(ledger);
      if (!before.isFile() || before.size === 0) throw new Error('empty or non-file registry');
      const rows = foldWorld(readResourceLedger(ledger), new Date()).actors.filter(a => a.kind === 'host' || a.kind === 'vm');
      const after = statSync(ledger);
      if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('registry changed while reading');
      if (!rows.length || rows.some(a => !a.host)) throw new Error('empty or incomplete host registry');
      const owners = new Map<string, (typeof rows)[number]>();
      for (const row of rows) {
        const key = registryHostName(row.host!);
        const previous = owners.get(key);
        if (!previous || (row.kind === 'host' && previous.kind !== 'host')) owners.set(key, row);
      }
      const actors = [...owners.values()].filter(a => a.registered && a.meta?.registryState !== 'retired' && a.meta?.registryState !== 'removed');
      if (!actors.length) throw new Error('empty or incomplete host registry');
      const aliases = actors.flatMap(a => Array.isArray(a.meta?.tags)
        ? a.meta.tags.filter((tag): tag is string => typeof tag === 'string' && tag.startsWith('cloud-name:')).map(tag => registryHostName(tag.slice('cloud-name:'.length)))
        : []);
      const names = [...new Set([...METRIC_NAMES, ...actors.map(a => registryHostName(a.host!)), ...aliases])].sort();
      const escaped = names.sort((a, b) => b.length - a.length || a.localeCompare(b)).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const source = `(?<![a-z0-9._-])(?:${[...escaped, ...HOST_SHAPES].join('|')})(?![a-z0-9._-])`;
      pattern = new RegExp(source, 'iu');
      metricId = `v10-${createHash('sha256').update(`${pattern.source}/${pattern.flags}`).digest('hex').slice(0, 12)}`;
    } catch (cause) {
      log(`host-name-literal-registry: not-measured — ${cause instanceof Error ? cause.message : String(cause)}`);
      if (cause instanceof Error && cause.message === 'invalid hostname in host registry') return 1;
    }
    let count: number;
    try {
      if (!io.ledgerPath && process.env.RESOURCE_FACTS_LEDGER) {
        const metric = liveHostMetric();
        pattern = metric.pattern;
        metricId = metric.id;
      }
      count = countHostNames(root, pattern, ledger);
    }
    catch (cause) {
      error('host-name-literal-coverage: not-measured — file scan failed');
      error(`host-name-literal-metric: scan failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      return 1;
    }
    log('host-name-literal-coverage: not-measured — live registry vocabulary and complete file coverage are not established');
    log(`registered-host-name-literal-count: ${count}`);
    log(`registered-host-name-literal-metric: ${metricId}`);
    let baseline: unknown;
    try { baseline = JSON.parse(readFileSync(join(root, 'scripts/host-name-literal-baseline.json'), 'utf8')); }
    catch { error('host-name-literal-metric: baseline missing or invalid'); return 1; }
    if (!baseline || typeof baseline !== 'object' || !('metric' in baseline) || !('count' in baseline) || !('owner' in baseline)
      || baseline.metric !== metricId || !Number.isSafeInteger(baseline.count) || (baseline.count as number) < 0
      || typeof baseline.owner !== 'string' || !/^[A-Z][A-Z0-9_-]*$/.test(baseline.owner)) {
      error('host-name-literal-metric: incompatible or invalid baseline'); return 1;
    }
    if (count > (baseline.count as number)) {
      error(`host-name-literal-increase: owner=${baseline.owner} baseline=${baseline.count} current=${count} increase=${count - (baseline.count as number)}`);
      return 1;
    }
  }
  return runHostPathLiteralGate(io);
}

if (import.meta.main) process.exit(runHostLiteralMetricsGate({ args: process.argv.slice(2) }));
