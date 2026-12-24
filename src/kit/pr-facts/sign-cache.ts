import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { withOpsValues } from '../ops-values/reader.js';
import type { CollectorDeps } from '../../judge-butler/collector.js';
import { security4Hits, type PrFacts } from '../../judge-butler/done-when.js';
import { bindingOf } from '../../land-graph/pr-binding.js';
import { getDefaultLogStore, type LogStore } from '../../mss/logging/log-store.js';
import { rulingStamp } from '../requirement-judge/edge-ruling.js';
import { reviewFacts } from '../requirement-judge/review-index.js';
import { sceneNameComparable } from '../requirement-judge/sim-evidence.js';
import { loadSimEvidencePolicy } from '../requirement-judge/sim-evidence-policy.js';
import { scenesNamed } from '../requirement-judge/sim-evidence-scenes.js';
import { readMeta } from './meta-batch.js';
import { liveInstallProbe, type InstallProbe } from '../serve-upgrade-watch/index.js';
import { allRuleReads, currentRuleReads, policyDocuments, policySnapshotHash, readPolicy, readsMatch, withRecordedRuleReads, withRuleReads, type RuleReads } from './rule-reads.js';

type Outcome = { pr: number; head: string | null; phase: 'collect' | 'sign'; ms: number; outcome: 'hit' | 'miss' };

export function logFacts(row: Outcome, store: LogStore | null = getDefaultLogStore()) {
  store?.insertBatch([{ surface: 'judge-butler', rec: {
    ts: new Date().toISOString(), category: 'judge-butler.pr-facts', event: row.outcome, level: 'info', data: row,
  } }]);
}

/** JUDGE-CACHE-MISS-UNCHANGED-HEAD: graphs/policies/judging.yaml pr_facts_cache. `inactiveRefreshTicks` = a PR whose head and
 *  land/review generation did not change is read fresh at most once per this many collect passes (1 = every pass · absent file
 *  or key = 1, the behaviour before the cache was persisted). */
export interface PrFactsCachePolicy { readonly inactiveRefreshTicks: number;
  /** JUDGE-FACTS-LOCAL-BATCH: seconds one tick may spend reading facts after signing · REST reads in that time. */
  readonly localBatchSec: number; readonly localRestMax: number;
  /** JUDGE-FACTS-COLD-CACHE: a reader starts another pass over the same list while it is younger than this · 0 = one pass. */
  readonly localTotalSec: number; readonly landedTextRefreshMin: number; readonly landedTextRefreshMax: number }
const policyFile = fileURLToPath(new URL('../../../graphs/policies/judging.yaml', import.meta.url));
export function loadPrFactsCachePolicy(path: string = policyFile): PrFactsCachePolicy {
  try {
    const y = withOpsValues('judging.yaml', readPolicy('judging.yaml', path)) as { pr_facts_cache?: { inactive_refresh_ticks?: unknown; local_batch_sec?: unknown; local_rest_max?: unknown; local_total_sec?: unknown; landed_text_refresh_min?: unknown; landed_text_refresh_max?: unknown } } | null;
    const num = (n: unknown, max: number, absent: number) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 ? Math.min(max, n) : absent;
    const c = y?.pr_facts_cache;
    return { inactiveRefreshTicks: num(c?.inactive_refresh_ticks, 1000, 1), localBatchSec: num(c?.local_batch_sec, 300, 60), localRestMax: num(c?.local_rest_max, 200, 20), localTotalSec: num(c?.local_total_sec, 3600, 0),
      landedTextRefreshMin: num(c?.landed_text_refresh_min, 1440, 60), landedTextRefreshMax: num(c?.landed_text_refresh_max, 20, 20) }; // source: #55043
  } catch { /* unreadable policy = refresh every pass */ }
  return { inactiveRefreshTicks: 1, localBatchSec: 60, localRestMax: 20, localTotalSec: 0, landedTextRefreshMin: 60, landedTextRefreshMax: 20 }; // source: #55043
}

/** The cache's knobs and the review supply's (how often · how long · how many) judge nothing: changing one must not drop every collected fact.
 *  `live_proof` is read from a cell's contract when it is signed, never from a PR (12-23: a new key there dropped the facts of 1,421 PRs,
 *  and 1,024 of 1,068 cells waited for them for over an hour). */
const ruleOf = (doc: unknown): unknown => {
  if (!doc || typeof doc !== 'object') return doc;
  const { pr_facts_cache: _knobs, postland_review: _supply, live_proof: _cellRule, ...rules } = doc as Record<string, unknown>;
  return rules;
};

/** Remove after v2 cache files have aged out; this is used only for their one-time takeover. */
function legacyRulesEpoch(root: string, files: readonly string[] = ['judging.yaml', 'judge-standards.yaml']): string | null {
  try {
    return createHash('sha256').update(JSON.stringify(files.map(f => ruleOf(parse(readFileSync(join(root, 'graphs/policies', f), 'utf8')))))).digest('hex');
  } catch { return null; }
}

/** JUDGE-GREEN-ZERO-1209: a stable stamp of the registered scene ids (size ⊕ FNV-1a of the sorted ids). */
const stamps = new WeakMap<ReadonlyMap<string, string>, string>();
export function sceneIndexStamp(index: ReadonlyMap<string, string>): string {
  const memo = stamps.get(index);
  if (memo) return memo;
  let h = 0x811c9dc5;
  for (const id of [...index.keys()].sort()) for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  const stamp = `${index.size}:${h.toString(16)}`;
  stamps.set(index, stamp);
  return stamp;
}
/** A serialisable generation: digests of the PR's latest land-ledger row and of its review-ledger projection. */
type Generation = { land: string; review: string };
interface Row extends Generation {
  facts: PrFacts;
  /** the collect pass that last read this PR fresh */
  pass: number;
  /** mutable evidence re-checked in this process (rows loaded from disk start unchecked) */
  checked: boolean;
  /** `facts.binding` was computed against this process's cells (rows loaded from disk are re-bound) */
  bound: boolean;
  rules?: RuleReads;
  rulesSeal?: string;
}
const FILE_VERSION = 2; // 2 = epoch is the rules only · the scene registry is saved beside it and compared per row
const SAVE_EVERY_MS = 20_000; // not-policy: how often a long pass persists the cache (a killed tick keeps what it read)

const digests = new WeakMap<object, string>();
function digestOf(value: unknown): string {
  if (value && typeof value === 'object') {
    const memo = digests.get(value);
    if (memo) return memo;
  }
  const text = JSON.stringify(value ?? null, (_k, v: unknown) => (v instanceof Map ? [...v.entries()] : v));
  const out = createHash('sha1').update(text).digest('hex');
  if (value && typeof value === 'object') digests.set(value, out);
  return out;
}

export interface SigningCacheOptions {
  /** Persist rows here across tick processes (absent = in-process only). */
  readonly file?: string;
  /** The rules the facts were derived under (prFactsCacheRulesHash): a different epoch drops the file's rows. */
  readonly epoch?: () => string | null;
  /** The installed policy root. Enables per-row rule reads and a separate v3 file. */
  readonly rulesRoot?: string;
  /** JUDGE-CACHE-STILL-MISS-AFTER-49478: the scene registry (simSceneIndex · id → world). Nearly every install registers a few
   *  new scenes, so a registry change drops only the rows whose scene facts could read a changed id (sceneSensitive) — not the
   *  whole file. Absent = scene facts are not tracked (tests · callers without a registry). */
  readonly scenes?: () => ReadonlyMap<string, string> | null;
  /** Install identity captured by the caller, if available. */
  readonly installProbe?: InstallProbe;
  /** pr_facts_cache.inactive_refresh_ticks (loadPrFactsCachePolicy) · absent = 1. */
  readonly inactiveRefreshTicks?: number;
  readonly now?: () => number;
  /** DIRECTOR's rows about this PR ('' = none that count): a new one makes the saved fact old at once (JUDGE-READS-EDGE-RULING). */
  readonly ruling?: (pr: number) => string;
}

// Generations are content digests of the PR's own ledger rows, so they survive a process restart or an index rebuild. Never
// promote a carried row or stamp a read with a generation observed afterwards.
export function signingCache(root: string, land: (pr: number) => unknown, log: (row: Outcome) => void = logFacts, opts: SigningCacheOptions = {}) {
  const rows = new Map<number, Row>();
  const touched = new Set<number>(); // rows this process changed: only these may replace what another publisher wrote meanwhile
  let hits = 0, misses = 0;
  const now = opts.now ?? Date.now;
  const refreshTicks = Math.max(1, Math.floor(opts.inactiveRefreshTicks ?? 1));
  let pass = 0; let loaded = false; let dirty = false; let savedAt = now();
  const install = opts.installProbe ?? liveInstallProbe();
  let loadedDisk: string | undefined;
  // A v2 process can still write its original pathname after an install. Separate files fence both generations.
  const file = opts.file && opts.rulesRoot ? `${opts.file}.v3` : opts.file;
  const seal = (reads: RuleReads) => createHash('sha256').update(JSON.stringify(Object.entries(reads).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))).digest('hex');
  const snapshot = (() => { if (!opts.rulesRoot) return undefined; try { const docs = policyDocuments(opts.rulesRoot); return { docs, policy: policySnapshotHash(docs) }; } catch { return null; } })();
  const docs = snapshot?.docs ?? (snapshot === null ? null : undefined);
  const snapshotPolicy = snapshot?.policy;
  let previousEpoch: string | null | undefined;
  const oldEpochOf = () => previousEpoch === undefined ? (previousEpoch = opts.rulesRoot ? legacyRulesEpoch(opts.rulesRoot) : null) : previousEpoch;
  const diskIdentity = (d: { v?: number; epoch?: string | null; scenes?: unknown; policy?: string }) => JSON.stringify([d.v ?? null, d.epoch ?? null, d.scenes ?? null, d.policy ?? null]);
  let epoch: string | null | undefined;
  const epochOf = () => (epoch === undefined ? (epoch = (() => { try { return opts.rulesRoot ? (docs ? 'per-row-v3' : null) : opts.epoch?.() ?? null; } catch { return null; } })()) : epoch);
  let sceneIndex: ReadonlyMap<string, string> | null | undefined;
  const scenesOf = () => (sceneIndex === undefined ? (sceneIndex = (() => { try { return opts.scenes?.() ?? null; } catch { return null; } })()) : sceneIndex);
  const load = () => {
    if (loaded) return;
    loaded = true;
    loadedDisk = diskIdentity({});
    if (!file || epochOf() === null) return;
    try {
      const legacy = !!opts.rulesRoot && !existsSync(file) && !!opts.file && existsSync(opts.file);
      if (!existsSync(file) && !legacy) return;
      const saved = JSON.parse(readFileSync(legacy ? opts.file! : file, 'utf8')) as { v?: number; epoch?: string | null; policy?: string; pass?: number; scenes?: unknown; rows?: Record<string, Omit<Row, 'checked' | 'bound'>> };
      if (!legacy) loadedDisk = diskIdentity(saved);
      if (legacy ? saved.v !== FILE_VERSION || saved.epoch !== oldEpochOf() : saved.v !== (opts.rulesRoot ? 3 : FILE_VERSION) || (saved.epoch ?? null) !== epochOf()) return;
      const changed = opts.scenes ? changedScenes(saved.scenes, scenesOf()) : new Map<string, string>();
      if (changed === null) return; // a registry we cannot compare against = nothing carried
      const scenePaths = changed.size ? loadSimEvidencePolicy().scenePaths : [];
      pass = typeof saved.pass === 'number' ? saved.pass : 0;
      const legacyReads = legacy && docs ? allRuleReads(docs) : undefined;
      for (const [k, r] of Object.entries(saved.rows ?? {})) {
        const pr = Number(k);
        if (!Number.isSafeInteger(pr) || !r?.facts || typeof r.land !== 'string' || typeof r.review !== 'string') continue;
        const rules = legacyReads ?? r.rules;
        if (opts.rulesRoot && (!docs || !rules || !readsMatch(rules, docs) || (!legacy && r.rulesSeal !== seal(rules)))) { dirty = true; touched.add(pr); continue; }
        if (changed.size && sceneSensitive(r.facts, changed, scenePaths)) { dirty = true; touched.add(pr); continue; }
        rows.set(pr, { land: r.land, review: r.review, pass: typeof r.pass === 'number' ? r.pass : 0, facts: { ...r.facts, binding: null }, checked: false, bound: false, ...(rules ? { rules, rulesSeal: seal(rules) } : {}) });
      }
      if (legacy) dirty = true;
    } catch { rows.clear(); pass = 0; }
  };
  const generation = (pr: number): Generation | undefined => {
    const review = reviewFacts(root, pr);
    if (!('projection' in review)) return;
    const rows = review.rows ?? review.projection.list, ruled = (opts.ruling ?? rulingStamp)(pr);
    return { land: digestOf(land(pr)), review: digestOf(ruled ? [rows, ruled] : rows) };
  };
  const report = (row: Outcome) => {
    if (row.outcome === 'hit') hits++;
    if (row.outcome === 'miss') misses++;
    try { log(row); } catch { /* unavailable telemetry cannot change a verdict */ }
  };
  const save = (force: boolean) => {
    if (!dirty || !file || epochOf() === null || (!force && now() - savedAt < SAVE_EVERY_MS)) return;
    try {
      const installed = install?.installed();
      if (install?.running.commit && installed?.commit && install.running.id !== installed.id) return;
    } catch { /* an unreadable install keeps the existing behaviour */ }
    const out: Record<string, Omit<Row, 'checked' | 'bound'>> = {};
    for (const [pr, r] of rows) { const { binding: _b, ...facts } = r.facts; out[pr] = { land: r.land, review: r.review, pass: r.pass, facts: facts as PrFacts, ...(r.rules ? { rules: r.rules, rulesSeal: r.rulesSeal } : {}) }; }
    try {
      const disk = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { v?: number; epoch?: string | null; policy?: string; pass?: number; scenes?: unknown; rows?: typeof out } : {};
      // A different registry or rules appeared since this instance loaded: never roll it back.
      if (loadedDisk !== diskIdentity(disk) && (disk.v !== (opts.rulesRoot ? 3 : FILE_VERSION) || disk.epoch !== epochOf() || (opts.rulesRoot && disk.policy !== snapshotPolicy) || (opts.scenes && changedScenes(disk.scenes, scenesOf())?.size !== 0))) return;
      if (disk.v === (opts.rulesRoot ? 3 : FILE_VERSION) && disk.epoch === epochOf() && (!opts.scenes || changedScenes(disk.scenes, scenesOf())?.size === 0)) {
        for (const [pr, r] of Object.entries(disk.rows ?? {})) if (!touched.has(Number(pr)) && (!opts.rulesRoot || (docs && readsMatch(r.rules, docs) && r.rulesSeal === seal(r.rules!)))) out[pr] = r;
        pass = Math.max(pass, disk.pass ?? 0);
      }
    } catch { /* an unreadable file has nothing to keep */ }
    try {
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      const scenes = opts.scenes ? scenesOf() : undefined;
      if (opts.scenes && !scenes) return; // no registry to stamp the rows with = do not persist
      const version = opts.rulesRoot ? 3 : FILE_VERSION;
      const policy = snapshotPolicy;
      writeFileSync(temp, JSON.stringify({ v: version, epoch: epochOf(), ...(policy ? { policy } : {}), pass, ...(scenes ? { scenes: [...scenes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) } : {}), rows: out }));
      renameSync(temp, file);
      loadedDisk = diskIdentity({ v: version, epoch: epochOf(), ...(policy ? { policy } : {}), ...(scenes ? { scenes: [...scenes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) } : {}) });
      dirty = false; savedAt = now();
    } catch { /* cache only */ }
  };
  /** The row whose head and generation still match the ledgers (mutable evidence is not checked here). */
  const current = (pr: number, d: CollectorDeps): Row | undefined => {
    load();
    const row = rows.get(pr);
    if (!row || !d.merged.has(pr)) return;
    if (d.cacheDir) {
      const meta = readMeta(join(d.cacheDir, 'pr-meta.json'))[String(pr)];
      if (meta && meta.head === row.facts.landedHead && meta.body !== row.facts.body) return;
    }
    const ledger = d.landedHead(pr);
    if ((ledger ?? undefined) !== row.facts.ledgerHead || (ledger ?? d.mergedHead?.(pr) ?? null) !== row.facts.landedHead) return;
    const stamp = generation(pr);
    if (!stamp || stamp.land !== row.land || stamp.review !== row.review) return;
    return row;
  };
  return {
    path: () => file,
    track<T>(run: () => T): T { return withRuleReads(opts.rulesRoot, run); },
    capture<T>(run: () => T): { value: T; rules: RuleReads | null } {
      return withRuleReads(opts.rulesRoot, () => { const value = run(); return { value, rules: currentRuleReads() }; });
    },
    publishRules<T>(rules: RuleReads | undefined, run: () => T): T | undefined {
      if (opts.rulesRoot && (!docs || !readsMatch(rules, docs))) return undefined;
      return withRecordedRuleReads(rules ?? {}, run);
    },
    token(pr: number): string {
      load();
      const row = rows.get(pr), scenes = scenesOf();
      // Only registrations this PR can read belong to its generation. Unknown facts remain conservative.
      const paths = row && scenes ? loadSimEvidencePolicy().scenePaths : [];
      const relevant = scenes && row ? [...scenes].filter(([id, world]) => sceneSensitive(row.facts, new Map([[id, world]]), paths)) : scenes ? [...scenes] : null;
      return JSON.stringify([epochOf(), generation(pr), row?.pass ?? null, digestOf(relevant?.sort())]);
    },
    /** Reuse is cheap; due rows re-read mutable evidence before serving while their refresh waits. */
    cached(pr: number, d: CollectorDeps, ready = true) {
      const start = performance.now(), row = current(pr, d);
      const facts = row && (ready || stillValid(row.facts, d)) ? rebind(pr, row.facts, d) : undefined;
      report({ phase: 'collect', pr, head: d.landedHead(pr), outcome: facts ? 'hit' : 'miss', ms: performance.now() - start });
      return facts;
    },
    /** JUDGE-CACHE-MISS-UNCHANGED-HEAD: one budgeted collect pass starts — the counter the inactive refresh is measured in. */
    hitRatio: () => hits + misses ? hits / (hits + misses) : null,
    beginPass(): number { load(); pass++; dirty = true; return pass; },
    /** active = nothing reusable (new · moved head · changed ledgers) · due = unchanged but its refresh is due · reuse = serve the row. */
    tier(pr: number, d: CollectorDeps): 'active' | 'due' | 'reuse' {
      const row = current(pr, d);
      // A deferred proof keeps its other facts visible and is retried on the next pass.
      if (!row || row.facts.mainReceiptProof || (row.facts.mainReceiptCheck?.accepted === false && ['main-receipt-budget', 'main-receipt-read-too-long'].includes(row.facts.mainReceiptCheck.reason)) || newReceipt(row.facts, d)) return 'active';
      return pass - row.pass < refreshTicks ? 'reuse' : 'due';
    },
    begin(pr: number, phase: Outcome['phase'] = 'collect') {
      load();
      const start = performance.now();
      const stamp = generation(pr);
      return (facts: PrFacts, complete: boolean) => {
        const prior = rows.get(pr);
        const rules = opts.rulesRoot ? currentRuleReads() : null;
        touched.add(pr);
        rows.delete(pr);
        if (complete && stamp && facts.landedHead && facts.files && !facts.carried && !facts.diffReadFailed && (!opts.rulesRoot || (rules && docs && readsMatch(rules, docs)))) {
          rows.set(pr, { ...stamp, facts, pass, checked: true, bound: true, ...(rules ? { rules, rulesSeal: seal(rules) } : {}) });
        } else if (prior && stamp && facts.landedHead && prior.facts.landedHead === facts.landedHead && prior.facts.ledgerHead === facts.ledgerHead && prior.land === stamp.land && prior.review === stamp.review) {
          // An incomplete re-read (diff quota · facts job still pending) does not evict a complete row of the same generation;
          // its mutable evidence is checked again before the next use and its refresh waits another interval.
          rows.set(pr, { ...prior, pass, checked: false });
        }
        dirty = true;
        report({ phase, pr, head: facts.landedHead, outcome: 'miss', ms: performance.now() - start });
      };
    },
    lookup(pr: number, d: CollectorDeps, final: boolean, phase: Outcome['phase'] = 'sign') {
      const start = performance.now();
      const row = current(pr, d);
      if (!row) return;
      // Receipts and saved security/review files can change outside both ledgers. A row from an earlier process is checked once.
      if ((final || !row.checked) && !stillValid(row.facts, d)) return;
      row.checked = true;
      if (!row.bound) {
        const facts = rebind(pr, row.facts, d);
        if (!facts) return;
        row.facts = facts; row.bound = true;
      }
      report({ phase, pr, head: row.facts.landedHead, outcome: 'hit', ms: performance.now() - start });
      return row.facts;
    },
    flush(force = false) { save(force); },
  };
}

/** The scene ids whose registration differs (added · removed · moved world) between the saved registry and `now` (id → world of
 *  either side) · null = either side unreadable. */
export function changedScenes(saved: unknown, now: ReadonlyMap<string, string> | null): Map<string, string> | null {
  if (!now || !Array.isArray(saved)) return null;
  const before = new Map<string, string>();
  for (const e of saved) {
    if (!Array.isArray(e) || typeof e[0] !== 'string' || typeof e[1] !== 'string') return null;
    before.set(e[0], e[1]);
  }
  const out = new Map<string, string>();
  for (const [id, world] of now) if (before.get(id) !== world) out.set(id, world);
  for (const [id, world] of before) if (!now.has(id)) out.set(id, world);
  return out;
}

/** Could this PR's scene facts read a changed registry id? Its body names one (collector `scenes` = body ∩ own diff), its stored
 *  scene sets hold one, or — only when the body bound no scene, the one case the collector reads the diff for scenes
 *  (`diffScenes`) — its own change touches a scene path. SIGN-CACHE-SCENE-NAMES: with the names of that change stored, only a changed
 *  id among them counts (12-22: every registration dropped the same 140 of 636 rows, whichever scene was added). */
export function sceneSensitive(f: Pick<PrFacts, 'body' | 'scenes' | 'diffScenes' | 'diffNames' | 'files'>, changed: ReadonlyMap<string, string>, scenePaths: readonly string[]): boolean {
  if (!changed.size) return false;
  if (f.body && scenesNamed(f.body, changed).length) return true;
  if ([...(f.scenes ?? []), ...(f.diffScenes ?? [])].some(s => changed.has(s))) return true;
  if (f.scenes?.length) return false;
  if (f.diffNames && [...changed.keys()].every(sceneNameComparable)) return f.diffNames.some(name => changed.has(name));
  return (f.files ?? []).some(file => scenePaths.some(p => file.startsWith(p)));
}

/** JUDGE-NEW-RECEIPT-READ-NOW: a receipt is written beside both ledgers, so no generation moves with it. 12-23 19:11: 65 landed heads had
 *  a passing receipt, some for an hour, and the judge still answered «no receipt» because each row waited for its refresh. Only a row
 *  that a receipt can still help is asked (none yet, or a failing one); a passing receipt costs no read here. */
function newReceipt(f: PrFacts, d: CollectorDeps): boolean {
  if (!f.landedHead) return false;
  // A red receipt whose tests cannot be counted (the merge with main failed) can still be helped by a new one; counted good tests cannot.
  const counted = f.receipt?.focused && 'fail' in f.receipt.focused && f.receipt.focused.fail === 0 && f.receipt.focused.pass > 0;
  if (f.receipt?.focusedExit === 0 && (counted || !/(?:^|\/)PREGATE-RED\//u.test(f.receipt.dir))) return false;
  try { return JSON.stringify(d.receipt(f.pr, f.landedHead) ?? null) !== JSON.stringify(f.receipt ?? null); } catch { return false; }
}

/** A persisted row's cell binding is recomputed against this tick's cells (same meta cache and rule as the collector). */
function rebind(pr: number, f: PrFacts, d: CollectorDeps): PrFacts | null {
  if (!d.cells) return { ...f, binding: null };
  const meta = d.cacheDir ? readMeta(join(d.cacheDir, 'pr-meta.json'))[String(pr)] : undefined;
  if (!meta || meta.head !== f.landedHead) return null;
  const binding = bindingOf(pr, meta, { cells: d.cells, ...(d.pipelineCells ? { pipeline: d.pipelineCells } : {}), ...(d.trail ? { trail: d.trail } : {}), ...(d.policy ? { policy: d.policy } : {}) });
  return { ...f, binding };
}

function stillValid(f: PrFacts, d: CollectorDeps) {
  const { pr, landedHead: head } = f;
  if (!head) return false;
  try {
    if (!isDeepStrictEqual(d.receipt(pr, head), f.receipt) ||
        (!f.receipt && (d.olderReceiptHead?.(pr, head) ?? null) !== (f.olderReceiptHead ?? null)) ||
        !isDeepStrictEqual(d.security(pr, head), f.securityFindings) ||
        !!d.securityPostLand?.() !== !!f.securityPostLand) return false;
    if (d.terra && f.files && security4Hits(f.files).length &&
        (d.terra(pr, head)?.verdict || null) !== (f.terraVerdict ?? null)) return false;
    const review = d.contractReview?.(pr, head);
    return (['reviewCoreClear', 'securityClear', 'reviewCarriedFrom', 'reviewCarryWhy', 'reviewSceneAbsent', 'reviewEdgeRuled'] as const)
      .every(key => isDeepStrictEqual(review?.[key], f[key]));
  } catch { return false; }
}
