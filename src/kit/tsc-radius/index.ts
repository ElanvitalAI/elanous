// TSC-RADIUS (0.4.5 P0 · 대표 12-04 01:34) — typecheck radius ⊕ per-host typecheck slot ledger. Pure: every effect is a port.
//
// S: every PR paid a whole-program typecheck (land preflight: all but *.md · base = a second whole-program run per main sha, computed
//    by every PR that hit the same new main at once). 12-04 01:3x gcp4 (125 GB) died of OOM with 39 tsc processes from three launchers.
// C: the gate already knew the affected roots of a change (src/self-implement/pwa-import-graph.ts reverseImportAffectedRoots) but the
//    land preflight never used them, nothing told a docs/YAML change apart from a code change, and nothing counted typecheck memory
//    across launchers on one host.
// Q: how does a PR pay only for the files its change can break, and a host never start more typecheck than its RAM holds?
// A: planRadius (skip · affected · full) · newDiagnostics (head first — zero head diagnostics ends the check) · admitSlot over one
//    ledger per host (pid ⊕ kind ⊕ GB ⊕ lease). Numbers = graphs/policies/tsc-radius.yaml.
//
// 세 얼굴: 관측 = `TSC_RADIUS mode=… roots=… reason=…` ⊕ `TSC_SLOT acquired|waiting|refused kind=… used=…/cap=…` lines (the caller
//   prints them) / 판단 근거 = the plan's reason and the slot verdict's why / 수복과 인계 = full program on any doubt (plan failure,
//   hub, promotion) · no free slot → wait, then «no-free-slot» so the caller goes to the next host · dead holder → pruned by pid / lease.
import { createHash } from 'node:crypto';
import { parse as parseYaml } from 'yaml';

export type SlotKind = 'gate-full' | 'land-full' | 'pwa-env' | 'affected' | 'isolation';
export const SLOT_KINDS: readonly SlotKind[] = ['gate-full', 'land-full', 'pwa-env', 'affected', 'isolation'];

export interface TscRadiusPolicy {
  radius: { inert: RegExp[]; fullTriggers: RegExp[]; landConfig: string; landRootPrefixes: string[]; hubMaxRoots: number; hubMaxRootFraction: number };
  baseCache: { dir: string; lockWaitSec: number; keepHours: number };
  slots: { dir: string; memReserveGb: number; memReserveFrac: number; lockStaleSec: number; pollSec: number; waitSec: number; optionalWaitSec: number; gb: Record<SlotKind, number>; gbTsgo: Record<SlotKind, number>; gbBun: Record<SlotKind, number>; leaseSec: Record<SlotKind, number> };
  compiler: { tsgoPackage: string; tsgoVersion: string };
  dts: { dir: string; lockWaitSec: number; keep: number; keepHours: number; maxReuseCommits: number; maxReuseChanged: number };
}

function record(value: unknown, key: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`invalid ${key}`);
  return value as Record<string, unknown>;
}
function positive(value: unknown, key: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`invalid ${key}`);
  return value;
}
function text(value: unknown, key: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`invalid ${key}`);
  return value;
}
function strings(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v)) throw new Error(`invalid ${key}`);
  return value as string[];
}
function perKind(value: unknown, key: string): Record<SlotKind, number> {
  const r = record(value, key);
  for (const kind of Object.keys(r)) if (!SLOT_KINDS.includes(kind as SlotKind)) throw new Error(`unknown ${key} key: ${kind}`);
  return Object.fromEntries(SLOT_KINDS.map((kind) => [kind, positive(r[kind], `${key}.${kind}`)])) as Record<SlotKind, number>;
}

export function parseTscRadiusPolicy(source: string, readSection?: (filename: string) => string): TscRadiusPolicy {
  const doc = record(parseYaml(source), 'document');
  if (doc.schema !== 1) throw new Error('invalid schema');
  function section(key: 'slots' | 'compiler' | 'dts'): Record<string, unknown> {
    const value = doc[key];
    if (typeof value !== 'string') return record(value, key);
    if (!readSection || !/^[\w-]+\.yaml$/.test(value)) throw new Error(`invalid ${key} policy file: ${value}`);
    return record(parseYaml(readSection(value)), key);
  }
  const r = record(doc.radius, 'radius');
  const b = record(doc.base_cache, 'base_cache');
  const s = section('slots');
  const slotKeys = new Set(['dir', 'mem_reserve_gb', 'mem_reserve_frac', 'lock_stale_sec', 'poll_sec', 'wait_sec', 'optional_wait_sec', 'gb', 'gb_tsgo', 'gb_bun', 'lease_sec']);
  for (const key of Object.keys(s)) if (!slotKeys.has(key)) throw new Error(`unknown slots key: ${key}`);
  const reserveFraction = positive(s.mem_reserve_frac, 'slots.mem_reserve_frac');
  if (reserveFraction > 1) throw new Error('invalid slots.mem_reserve_frac');
  const optionalWait = s.optional_wait_sec;
  if (typeof optionalWait !== 'number' || !Number.isFinite(optionalWait) || optionalWait < 0) throw new Error('invalid slots.optional_wait_sec');
  const fraction = positive(r.hub_max_root_fraction, 'radius.hub_max_root_fraction');
  if (fraction > 1) throw new Error('invalid radius.hub_max_root_fraction');
  return {
    radius: {
      inert: strings(r.inert, 'radius.inert').map((p) => new RegExp(p)),
      fullTriggers: strings(r.full_triggers, 'radius.full_triggers').map((p) => new RegExp(p)),
      landConfig: text(r.land_config, 'radius.land_config'),
      landRootPrefixes: strings(r.land_root_prefixes, 'radius.land_root_prefixes'),
      hubMaxRoots: positive(r.hub_max_roots, 'radius.hub_max_roots'),
      hubMaxRootFraction: fraction,
    },
    baseCache: { dir: text(b.dir, 'base_cache.dir'), lockWaitSec: positive(b.lock_wait_sec, 'base_cache.lock_wait_sec'), keepHours: positive(b.keep_hours, 'base_cache.keep_hours') },
    slots: {
      dir: text(s.dir, 'slots.dir'),
      memReserveGb: positive(s.mem_reserve_gb, 'slots.mem_reserve_gb'),
      memReserveFrac: reserveFraction,
      lockStaleSec: positive(s.lock_stale_sec, 'slots.lock_stale_sec'),
      pollSec: positive(s.poll_sec, 'slots.poll_sec'),
      waitSec: positive(s.wait_sec, 'slots.wait_sec'),
      optionalWaitSec: optionalWait,
      gb: perKind(s.gb, 'slots.gb'),
      gbTsgo: perKind(s.gb_tsgo, 'slots.gb_tsgo'),
      gbBun: perKind(s.gb_bun ?? s.gb_tsgo, 'slots.gb_bun'),
      leaseSec: perKind(s.lease_sec, 'slots.lease_sec'),
    },
    dts: (() => {
      const d = section('dts');
      return {
        dir: text(d.dir, 'dts.dir'), lockWaitSec: positive(d.lock_wait_sec, 'dts.lock_wait_sec'), keep: positive(d.keep, 'dts.keep'),
        keepHours: positive(d.keep_hours, 'dts.keep_hours'), maxReuseCommits: positive(d.max_reuse_commits, 'dts.max_reuse_commits'),
        maxReuseChanged: positive(d.max_reuse_changed, 'dts.max_reuse_changed'),
      };
    })(),
    compiler: (() => {
      const c = section('compiler');
      const version = text(c.tsgo_version, 'compiler.tsgo_version');
      if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) throw new Error('invalid compiler.tsgo_version (exact version, no range)');
      return { tsgoPackage: text(c.tsgo_package, 'compiler.tsgo_package'), tsgoVersion: version };
    })(),
  };
}

// ── compiler ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Compiler = { name: 'tsgo'; version: string } | { name: 'tsc'; fallback: string };

/**
 * Pure. tsgo (the native compiler) judges when the pinned version is installed in the tree — else tsc, with the reason recorded.
 * Base and head of one verdict always use the same compiler (the caller keys the base cache by it).
 */
export function pickCompiler(installedTsgo: string | null, policy: TscRadiusPolicy['compiler']): Compiler {
  if (installedTsgo === null) return { name: 'tsc', fallback: 'tsgo-not-installed' };
  if (installedTsgo !== policy.tsgoVersion) return { name: 'tsc', fallback: `tsgo-version ${installedTsgo} ≠ pinned ${policy.tsgoVersion}` };
  return { name: 'tsgo', version: installedTsgo };
}

/** Whose size a check takes from the host: `bun check` stands in for tsgo and needs a fifth of its memory. */
export type SlotCompiler = 'tsc' | 'tsgo' | 'bun';
export const slotCompiler = (c: Compiler): SlotCompiler => c.name === 'tsgo' && c.version.startsWith('bun-') ? 'bun' : c.name;
/** The least a check of `kind` reserves. */
export const slotGb = (slots: TscRadiusPolicy['slots'], compiler: SlotCompiler, kind: SlotKind): number => (compiler === 'bun' ? slots.gbBun : compiler === 'tsgo' ? slots.gbTsgo : slots.gb)[kind];

/** A compiler run that did not produce a verdict (signal · crash · nonzero exit without one diagnostic) — retry with tsc. */
export function compilerCrashed(rc: number | null, out: string): boolean {
  if (rc === null || rc > 2) return true;
  return rc !== 0 && !/: error TS\d+:/.test(out);
}

// ── radius ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type RadiusPlan =
  | { mode: 'skip'; reason: string; changed: number }
  | { mode: 'full'; reason: string; changed: number; roots?: number }
  | { mode: 'affected'; reason: string; changed: number; roots: string[] };

export interface RadiusInput {
  /** Every path the change touches (repo-relative, `git diff --name-only main integ`). */
  changed: readonly string[];
  /** Changed .ts → affected roots (changed ⊕ direct importers ⊕ ambient) or a failure. Called only when a plan needs roots. */
  affectedRoots(changedTs: ReadonlySet<string>): { roots: Set<string> } | { failure: string };
  /** Listed sources of the program the roots belong to (denominator of the hub fraction). */
  listedSources: number;
  /** Export-shape promotions (required field added · exported symbol removed · parameter count raised) — any → whole program. */
  promotions(changedTs: ReadonlySet<string>): string[];
  /** Changed .ts files that declare global / ambient module augmentations (their change reaches files without an import edge). */
  ambientChanged(changedTs: ReadonlySet<string>): string[];
}

/** Pure. Decide the typecheck radius of one change. Any doubt goes to the whole program — never to a smaller root set. */
export function planRadius(input: RadiusInput, policy: TscRadiusPolicy['radius']): RadiusPlan {
  const changed = [...new Set(input.changed)];
  const relevant = changed.filter((path) => !policy.inert.some((re) => re.test(path)));
  if (relevant.length === 0) return { mode: 'skip', reason: changed.length ? 'no-typecheck-relevant-file' : 'empty-diff', changed: changed.length };
  const trigger = relevant.find((path) => policy.fullTriggers.some((re) => re.test(path)));
  if (trigger) return { mode: 'full', reason: `full-trigger:${trigger}`, changed: changed.length };
  const ts = relevant.filter((path) => /\.(?:ts|tsx|mts|cts)$/.test(path));
  const other = relevant.filter((path) => !ts.includes(path));
  // A changed .json under a program root can be imported (resolveJsonModule) — no import edge is tracked for it → whole program.
  const programJson = other.find((path) => policy.landRootPrefixes.some((p) => path.startsWith(p)));
  if (programJson) return { mode: 'full', reason: `untracked-edge:${programJson}`, changed: changed.length };
  const inProgram = new Set(ts.filter((path) => policy.landRootPrefixes.some((p) => path.startsWith(p))));
  if (inProgram.size === 0) return { mode: 'skip', reason: 'no-file-in-land-program', changed: changed.length };
  const ambient = input.ambientChanged(inProgram);
  if (ambient.length) return { mode: 'full', reason: `ambient-change:${ambient[0]}`, changed: changed.length };
  const promoted = input.promotions(inProgram);
  if (promoted.length) return { mode: 'full', reason: `export-shape:${promoted[0]}`, changed: changed.length };
  const computed = input.affectedRoots(inProgram);
  if ('failure' in computed) return { mode: 'full', reason: `roots-failed:${computed.failure}`, changed: changed.length };
  const roots = [...computed.roots].filter((path) => policy.landRootPrefixes.some((p) => path.startsWith(p))).sort();
  if (![...inProgram].every((path) => roots.includes(path))) return { mode: 'full', reason: 'roots-missing-changed-file', changed: changed.length, roots: roots.length };
  if (roots.length > policy.hubMaxRoots) return { mode: 'full', reason: `hub:roots ${roots.length} > ${policy.hubMaxRoots}`, changed: changed.length, roots: roots.length };
  if (input.listedSources > 0 && roots.length / input.listedSources > policy.hubMaxRootFraction) {
    return { mode: 'full', reason: `hub:roots ${roots.length}/${input.listedSources} > ${policy.hubMaxRootFraction}`, changed: changed.length, roots: roots.length };
  }
  return { mode: 'affected', reason: `changed ${inProgram.size} + importers/ambient ${roots.length - inProgram.size}`, changed: changed.length, roots };
}

/** Pure. A path-only verdict (no import graph): the skip plan when the change can never alter the land typecheck, else null. */
export function radiusSkips(changed: readonly string[], policy: TscRadiusPolicy['radius']): RadiusPlan | null {
  const refuse = (): never => { throw new Error('needs-graph'); };
  try {
    const plan = planRadius({ changed, listedSources: 0, affectedRoots: refuse, promotions: refuse, ambientChanged: refuse }, policy);
    return plan.mode === 'skip' ? plan : null;
  } catch { return null; }
}

/** The tsconfig an affected plan runs: `files` replaces `include`, ambient declarations still enter through `include`. */
export function radiusTsconfig(plan: Extract<RadiusPlan, { mode: 'affected' }>, policy: TscRadiusPolicy['radius']): string {
  return `${JSON.stringify({ extends: `./${policy.landConfig}`, include: policy.landRootPrefixes.map((p) => `${p}**/*.d.ts`), files: plan.roots }, null, 2)}\n`;
}

/** Cache key of one program: whole program = «full» · affected = sha256 of the root list (12 hex). */
export function programKey(plan: RadiusPlan): string {
  if (plan.mode !== 'affected') return 'full';
  return `roots-${createHash('sha256').update(plan.roots.join('\n')).digest('hex').slice(0, 12)}`;
}

/** Base result cache key: a new main sha or a different program never reads another key's result. */
export function baseCacheKey(main: string, plan: RadiusPlan): string {
  if (!/^[0-9a-f]{40}$/.test(main)) throw new Error(`base cache key needs a full main sha, got ${main}`);
  return `${main}-${programKey(plan)}`;
}

// ── diagnostics ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** tsc `--pretty false` output → sorted diagnostic keys with line·column removed (same as ci-typecheck-main-delta.sh's awk). */
export function normalizeDiagnostics(out: string, trees: readonly string[] = []): string[] {
  const keys: string[] = [];
  let block: string | undefined;
  // Messages can carry the tree's absolute path (TS4058 «… from external module "/abs/tree/src/x"»): head and base run in different
  // worktrees, so the path is removed or every such diagnostic reads as new (12-04 e2e #42373: 2 false new_errors).
  const strip = (text: string) => trees.reduce((t, tree) => (tree ? t.split(`${tree.replace(/\/+$/, '')}/`).join('') : t), text);
  const flush = () => { if (block !== undefined) keys.push(strip(block.replace(/\(\d+,\d+\): error TS/, ': error TS'))); block = undefined; };
  for (const line of out.split(/\r?\n/)) {
    if (/^\S.*: error TS\d+:/.test(line)) { flush(); block = line; continue; }
    if (block !== undefined && /^\s+/.test(line)) { block += ` | ${line.replace(/^\s+/, '')}`; continue; }
    flush();
  }
  flush();
  return keys.sort();
}

/** The same diagnostic with its quoted compound types in one order, or null when it quotes none. The compiler names the parts of a union in another
 *  order from run to run; a text it cut short («... 25 more ...») shows other parts each time and cannot be put in order, so only that type is left
 *  out (12-23 COUNCIL-MEETS-ON-WHAT-IT-HAS TS2352: main's one error read as new in 11 PRs). A property name and a whole type always stay. */
const quotesOrdered = (key: string): string | null => {
  let compound = false;
  const text = key.replace(/'([^']*)'/gu, (whole, quoted: string) => {
    if (!/[{|&]/u.test(quoted)) return whole;
    compound = true;
    return quoted.includes('...') ? "'…'" : `'${quoted.split(/[{};|&,]/u).map(part => part.trim()).filter(Boolean).sort().join(' ; ')}'`;
  });
  return compound ? text.split(' | ')[0]! : null;
};

/** Head keys absent from the base keys (multiset: a second copy of an existing diagnostic is new). A key whose quoted compound types only read
 *  differently takes the place of a base key that is left over: the same file, number and sentence, and never one more of them than main has. */
export function newDiagnostics(head: readonly string[], base: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const key of base) left.set(key, (left.get(key) ?? 0) + 1);
  const added: string[] = [];
  for (const key of head) {
    const n = left.get(key) ?? 0;
    if (n > 0) left.set(key, n - 1); else added.push(key);
  }
  const spare = new Map<string, number>();
  for (const [key, n] of left) { const same = n > 0 ? quotesOrdered(key) : null; if (same !== null) spare.set(same, (spare.get(same) ?? 0) + n); }
  return added.filter(key => {
    const same = quotesOrdered(key), n = same === null ? 0 : spare.get(same) ?? 0;
    if (n > 0) spare.set(same!, n - 1);
    return n === 0;
  });
}

/** Cached base body → keys, or null when the body does not match its recorded sha256 (corrupt / half-written → recompute). */
export function readBaseCache(body: string | null, ok: string | null): string[] | null {
  if (body === null || ok === null) return null;
  const want = /sha256=([0-9a-f]{64})/.exec(ok)?.[1];
  if (!want || createHash('sha256').update(body).digest('hex') !== want) return null;
  return body === '' ? [] : body.split('\n');
}
export function writeBaseCacheOk(body: string, rc: number): string {
  return `rc=${rc} sha256=${createHash('sha256').update(body).digest('hex')}\n`;
}

export { acquireSlot, admitSlot, bodyCheckGb, seenSizeGb, liveEntries, releaseSlot } from './slot-ledger.js';
export type { AcquireResult, HeavyWorkLane, HeavyWorkReceipt, HostMemory, SlotEntry, SlotPorts, SlotVerdict } from './slot-ledger.js';
