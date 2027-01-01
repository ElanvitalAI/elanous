import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { withOpsValues } from '../ops-values/reader.js';
import type { CollectorDeps } from '../../judge-butler/collector.js';
import { security4Hits, type PrFacts } from '../../judge-butler/done-when.js';
import { bindingOf } from '../../land-graph/pr-binding.js';
import { getDefaultLogStore, type LogStore } from '../../mss/logging/log-store.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { rulingStamp } from '../requirement-judge/edge-ruling.js';
import { reviewFacts } from '../requirement-judge/review-index.js';
import { sceneNameComparable } from '../requirement-judge/sim-evidence.js';
import { loadSimEvidencePolicy } from '../requirement-judge/sim-evidence-policy.js';
import { scenesNamed } from '../requirement-judge/sim-evidence-scenes.js';
import { factsOfLanding, landingReaderOf, readMetaPr } from './meta-batch.js';
import { liveInstallProbe, type InstallProbe } from '../serve-upgrade-watch/index.js';
import { allRuleReads, currentRuleReads, policyDocuments, policySnapshotHash, readPolicy, readsMatch, withRecordedRuleReads, withRuleReads, type RuleReads } from './rule-reads.js';

type Outcome = { pr: number; head: string | null; phase: 'collect' | 'sign'; ms: number; outcome: 'hit' | 'miss' };
/** A save of the cache takes seconds; a round of the judge at most 24 minutes. A lock older than this belongs to nobody, also when its pid was given to another process. */
const SAVE_LOCK_STALE_MS = 30 * 60_000;   // not-policy: longer than any round of the judge
const SAVE_LOCK_TRIES_LAST = 400;         // not-policy: the save at the end of a round has no next one in its process: it waits about 10 s for a writer that is alive

export function writeFacts(event: string, data: object, store: LogStore | null = getDefaultLogStore()): void {
  store?.insertBatch([{ surface: 'judge-butler', rec: {
    ts: new Date().toISOString(), category: 'judge-butler.pr-facts', event, level: 'info', data,
  } }]);
}

const HITS_EVERY_MS = 10 * 60_000;   // not-policy: a round that is cut by its clock loses at most this much of its count

/** One row for the hits of a round, with their count, written when its process ends: each used to be a row and a transaction of its own (12-29: 61,000 an hour).
 *  A miss is work, so it keeps its own row. */
export function roundFacts(write: (event: string, data: object) => void = writeFacts, now: () => number = Date.now): ((row: Outcome) => void) & { end(): void } {
  let prs = new Set<number>(), count = { collect: 0, sign: 0 }, ms = 0, since = 0;
  const end = () => {
    if (!prs.size) return;
    const data = { count: count.collect + count.sign, ...count, prs: prs.size, ms: Math.round(ms) };
    prs = new Set(); count = { collect: 0, sign: 0 }; ms = 0;
    try { write('hit', data); } catch { /* unavailable telemetry cannot change a verdict */ }
  };
  let listens = false;
  return Object.assign((row: Outcome) => {
    if (row.outcome !== 'hit') return write(row.outcome, row);
    if (!listens) { listens = true; process.once('exit', end); }
    if (!prs.size) since = now();
    prs.add(row.pr); count[row.phase]++; ms += row.ms;
    if (now() - since >= HITS_EVERY_MS) end();
  }, { end });
}

/** JUDGE-CACHE-MISS-UNCHANGED-HEAD: graphs/policies/judging.yaml pr_facts_cache. `inactiveRefreshTicks` = a PR whose head and
 *  land/review generation did not change is read fresh at most once per this many collect passes (1 = every pass · absent file
 *  or key = 1, the behaviour before the cache was persisted). */
export interface PrFactsCachePolicy { readonly inactiveRefreshTicks: number; readonly sceneMigrationsPerRound: number;
  /** JUDGE-FACTS-LOCAL-BATCH: seconds one tick may spend reading facts after signing · REST reads in that time. */
  readonly localBatchSec: number; readonly localRestMax: number;
  /** JUDGE-FACTS-COLD-CACHE: a reader starts another pass over the same list while it is younger than this · 0 = one pass. */
  readonly localTotalSec: number; readonly landedTextRefreshMin: number; readonly landedTextRefreshMax: number;
  readonly sweepSliceRows: number; readonly sweepSliceSec: number; readonly cutCollectSec: number;
  /** Minutes the scene summaries of a PR's text and comments serve (sim-notes.ts). */
  readonly simNotesFreshMin: number }
const policyFile = fileURLToPath(new URL('../../../graphs/policies/judging.yaml', import.meta.url));
export function loadPrFactsCachePolicy(path: string = policyFile): PrFactsCachePolicy {
  try {
    const y = withOpsValues('judging.yaml', readPolicy('judging.yaml', path)) as { pr_facts_cache?: { inactive_refresh_ticks?: unknown; scene_migrations_per_round?: unknown; local_batch_sec?: unknown; local_rest_max?: unknown; local_total_sec?: unknown; landed_text_refresh_min?: unknown; landed_text_refresh_max?: unknown; sim_notes_fresh_min?: unknown; sweep_slice_rows?: unknown; sweep_slice_sec?: unknown; cut_collect_sec?: unknown } } | null;
    const num = (n: unknown, max: number, absent: number) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 ? Math.min(max, n) : absent;
    const c = y?.pr_facts_cache;
    return { sceneMigrationsPerRound: num(c?.scene_migrations_per_round, 10000, 500), inactiveRefreshTicks: num(c?.inactive_refresh_ticks, 1000, 1), localBatchSec: num(c?.local_batch_sec, 300, 60), localRestMax: num(c?.local_rest_max, 200, 20), localTotalSec: num(c?.local_total_sec, 3600, 0),
      sweepSliceRows: num(c?.sweep_slice_rows, 10000, 50), sweepSliceSec: num(c?.sweep_slice_sec, 300, 10), cutCollectSec: num(c?.cut_collect_sec, 300, 15),
      landedTextRefreshMin: num(c?.landed_text_refresh_min, 1440, 60), landedTextRefreshMax: num(c?.landed_text_refresh_max, 20, 20), // source: #55043
      simNotesFreshMin: num(c?.sim_notes_fresh_min, 30, 30) }; // source: #40971
  } catch { /* unreadable policy = refresh every pass */ }
  return { sceneMigrationsPerRound: 500, inactiveRefreshTicks: 1, localBatchSec: 60, localRestMax: 20, localTotalSec: 0, sweepSliceRows: 50, sweepSliceSec: 10, cutCollectSec: 15, landedTextRefreshMin: 60, landedTextRefreshMax: 20, simNotesFreshMin: 30 }; // source: #55043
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

/** JUDGE-GREEN-ZERO-1209: a stable stamp of the registered scene id/world pairs. */
export function sceneIndexStamp(index: ReadonlyMap<string, string>): string {
  let h = 0x811c9dc5;
  const pairs = JSON.stringify([...index].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  for (let i = 0; i < pairs.length; i++) { h ^= pairs.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${index.size}:${h.toString(16)}`;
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
  /** The PR's receipt folders (CollectorDeps.receiptMark) when the receipt was last asked and answered what `facts` holds. */
  receiptMark?: string;
  ownChangeMain?: string;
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
  /** UNREAD-WORLD-KEEPS-ITS-FACTS (12-29): worlds whose packs could not be read this time. Their scenes are missing from `scenes`, which says nothing
   *  about them: one bad row took 5,591 scenes away, and the facts of about 2,200 pull requests were thrown away as «changed». The facts stay saved
   *  and prove nothing meanwhile, because a scene that is not registered is refused where it is judged. */
  readonly unreadWorlds?: () => ReadonlySet<string>;
  /** Install identity captured by the caller, if available. */
  readonly installProbe?: InstallProbe;
  /** pr_facts_cache.inactive_refresh_ticks (loadPrFactsCachePolicy) · absent = 1. */
  readonly inactiveRefreshTicks?: number;
  readonly sceneMigrationsPerRound?: number;
  readonly now?: () => number;
  /** DIRECTOR's rows about this PR ('' = none that count): a new one makes the saved fact old at once (JUDGE-READS-EDGE-RULING). */
  readonly ruling?: (pr: number) => string;
  /** PRs for a cold decision. When shards exist, only these rows are opened from disk. */
  readonly prNumbers?: readonly number[];
}

/** Which file this is: a save puts a new one in place, so another writer's save always gives another mark. */
function fileMark(path: string): string | undefined {
  try { const s = statSync(path, { bigint: true }); return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`; } catch { return undefined; }
}

/** What the receipt folders of a PR look like: a new folder, a rewritten receipt or a raw that came home changes it. */
export function receiptFoldersMark(dirs: readonly string[]): string {
  const at = (path: string): number | null => { try { return statSync(path).mtimeMs; } catch { return null; } };
  return digestOf(dirs.map(dir => [dir, at(dir), at(join(dir, 'receipt.json'))]));
}

// Generations are content digests of the PR's own ledger rows, so they survive a process restart or an index rebuild. Never
// promote a carried row or stamp a read with a generation observed afterwards.
export function signingCache(root: string, land: (pr: number) => unknown, log: (row: Outcome) => void = roundFacts(), opts: SigningCacheOptions = {}) {
  const rows = new Map<number, Row>();
  const touched = new Set<number>(); // rows this process changed: only these may replace what another publisher wrote meanwhile
  let hits = 0, misses = 0;
  const walk = { rowsRead: 0, bytesParsed: 0, listFilesRead: 0, savesSkipped: 0, sceneCollectionScans: 0, sceneCollectionRows: 0 };
  const now = opts.now ?? Date.now;
  const refreshTicks = Math.max(1, Math.floor(opts.inactiveRefreshTicks ?? 1));
  let pass = 0; let headerLoaded = false; let headerValid = false; let dirty = false; let savedAt = now();
  const install = opts.installProbe ?? liveInstallProbe();
  let loadedDisk: string | undefined;
  let ownFile: string | undefined; // the file as this process wrote it last: while it stands there is nothing of another writer in it to merge
  // A v2 process can still write its original pathname after an install. Separate files fence both generations.
  const file = opts.file && opts.rulesRoot ? `${opts.file}.v3` : opts.file;
  const rowsDir = file ? `${file}.d` : undefined;
  const loadedPrs = new Set<number>();
  const migrations = new Map<number, { text: string; scenes: unknown }>();
  const migrationLimit = Math.max(0, Math.floor(opts.sceneMigrationsPerRound ?? 500));
  let migrationCount = 0;
  type StoredRow = Omit<Row, 'checked' | 'bound'> & { scenes?: unknown; scenesDigest?: string };
  const scenesDir = file ? `${file}.scenes` : undefined;
  const changedByDigest = new Map<string, Map<string, string> | null>();
  const sceneHash = (text: string) => createHash('sha256').update(text).digest('hex');
  const listChanged = (digest: string): Map<string, string> | null => {
    if (changedByDigest.has(digest)) return changedByDigest.get(digest)!;
    let changed: Map<string, string> | null = null;
    if (scenesDir && /^[a-f0-9]{64}$/.test(digest)) try {
      walk.listFilesRead++;
      const text = readFileSync(join(scenesDir, `${digest}.json`), 'utf8');
      if (sceneHash(text) === digest) changed = changedSince(JSON.parse(text));
    } catch { /* unknown, not unchanged */ }
    changedByDigest.set(digest, changed);
    return changed;
  };
  let headerScenes: unknown;
  let headerChanged: Map<string, string> | null = new Map();
  let legacyRows: Record<string, StoredRow> | undefined;
  let legacyIsOld = false;
  type Checked = { pass: number; rowPass: number; land: string; review: string };
  let checks: Record<string, Checked> = {};
  const checkUpdates = new Set<string>();
  type ReceiptMark = { mark: string; head: string; rowPass: number; land: string; review: string };
  let receiptMarks: Record<string, ReceiptMark> = {};
  const receiptUpdates = new Set<string>();
  let cursor: number | undefined, cursorChanged = false;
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
  /** What changed since a saved list, without the scenes of a world that could not be read. */
  const changedSince = (saved: unknown): Map<string, string> | null => {
    const changed = changedScenes(saved, scenesOf());
    if (!changed?.size) return changed;
    const unread = opts.unreadWorlds?.();
    if (unread?.size) for (const [id, world] of saved as [string, string][]) if (unread.has(world)) changed.delete(id);
    return changed;
  };
  const loadHeader = () => {
    if (headerLoaded) return;
    headerLoaded = true;
    loadedDisk = diskIdentity({});
    if (!file || epochOf() === null) return;
    try {
      const legacy = !!opts.rulesRoot && !existsSync(file) && !!opts.file && existsSync(opts.file);
      if (!existsSync(file) && !legacy) return;
      const saved = JSON.parse(readFileSync(legacy ? opts.file! : file, 'utf8')) as { v?: number; epoch?: string | null; policy?: string; pass?: number; scenes?: unknown; rows?: Record<string, StoredRow>; checks?: Record<string, Checked>; receiptMarks?: Record<string, ReceiptMark>; cursor?: number };
      if (!legacy) loadedDisk = diskIdentity(saved);
      if (legacy ? saved.v !== FILE_VERSION || saved.epoch !== oldEpochOf() : saved.v !== (opts.rulesRoot ? 3 : FILE_VERSION) || (saved.epoch ?? null) !== epochOf()) return;
      const changed = opts.scenes ? changedSince(saved.scenes) : new Map<string, string>();
      if (changed === null) return; // a registry we cannot compare against = nothing carried
      headerValid = true;
      headerScenes = saved.scenes;
      headerChanged = changed;
      receiptMarks = saved.receiptMarks && typeof saved.receiptMarks === 'object' ? saved.receiptMarks : {};
      checks = saved.checks && typeof saved.checks === 'object' ? saved.checks : {};
      cursor = Number.isSafeInteger(saved.cursor) ? saved.cursor : undefined;
      pass = typeof saved.pass === 'number' ? saved.pass : 0;
      if (saved.rows && !existsSync(rowsDir!)) { legacyRows = saved.rows; legacyIsOld = legacy; }
      if (legacy) dirty = true;
    } catch { rows.clear(); pass = 0; }
  };
  const acceptStoredRow = (pr: number, r: StoredRow | undefined, isLegacyOld: boolean): boolean => {
    if (!r?.facts || typeof r.land !== 'string' || typeof r.review !== 'string') return false;
    const legacyReads = isLegacyOld && docs ? allRuleReads(docs) : undefined;
    const rules = legacyReads ?? r.rules;
    if (opts.rulesRoot && (!docs || !rules || !readsMatch(rules, docs) || (!isLegacyOld && r.rulesSeal !== seal(rules)))) { dirty = true; touched.add(pr); return false; }
    if (opts.scenes) {
      const rowChanged = r.scenesDigest !== undefined ? listChanged(r.scenesDigest) : r.scenes !== undefined ? changedSince(r.scenes) : headerChanged;
      const scenePaths = rowChanged?.size ? loadSimEvidencePolicy().scenePaths : [];
      if (!rowChanged || (rowChanged.size && sceneSensitive(r.facts, rowChanged, scenePaths))) { dirty = true; touched.add(pr); return false; }
    }
    const checked = checks[String(pr)];
    if (checked && (checked.rowPass !== r.pass || checked.land !== r.land || checked.review !== r.review)) { delete checks[String(pr)]; checkUpdates.add(String(pr)); dirty = true; }
    const mark = receiptMarks[String(pr)];
    const receiptMark = mark && mark.head === r.facts.landedHead && mark.rowPass === r.pass && mark.land === r.land && mark.review === r.review ? mark.mark : undefined;
    rows.set(pr, { land: r.land, review: r.review, pass: typeof r.pass === 'number' ? r.pass : 0, facts: { ...r.facts, binding: null }, checked: false, bound: false, ...(r.ownChangeMain ? { ownChangeMain: r.ownChangeMain } : {}), ...(rules ? { rules, rulesSeal: seal(rules) } : {}), ...(receiptMark ? { receiptMark } : {}) });
    return true;
  };
  const loadPr = (pr: number) => {
    if (!Number.isSafeInteger(pr) || pr <= 0) return;
    loadHeader();
    if (loadedPrs.has(pr) || rows.has(pr)) return;
    loadedPrs.add(pr);
    if (!file || !rowsDir || !headerValid || epochOf() === null) return;
    try {
      const text = readFileSync(join(rowsDir, `${pr}.json`), 'utf8');
      walk.rowsRead++; walk.bytesParsed += Buffer.byteLength(text);
      const r = JSON.parse(text) as StoredRow;
      if (acceptStoredRow(pr, r, false) && opts.scenes && Array.isArray(r.scenes) && migrationCount < migrationLimit) {
        migrations.set(pr, { text, scenes: r.scenes }); migrationCount++; dirty = true;
      }
    } catch {
      if (!existsSync(rowsDir) && legacyRows?.[String(pr)]) {
        acceptStoredRow(pr, legacyRows[String(pr)], legacyIsOld);
      }
    }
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
  let sceneCollectionPending = false;
  const save = (force: boolean, slice = false, collectLists = force) => {
    if ((!dirty && !(force && sceneCollectionPending)) || !file || !rowsDir || epochOf() === null || (!force && !slice && now() - savedAt < SAVE_EVERY_MS)) return;
    try {
      const installed = install?.installed();
      if (install?.running.commit && installed?.commit && install.running.id !== installed.id) return;
    } catch { /* an unreadable install keeps the existing behaviour */ }
    // Publishers and collection share this lock, so that no list is removed while another writer still names it. The judge is cut by its wall clock in the
    // middle of a round often (last-tick.json: partial, killedBy): a lock whose holder is dead is taken over at once (the holder's pid stands in the lock file),
    // and only one of two takers gets in (storage/file-lock.ts). A lock held by a live writer makes this save wait for the next one, and says so in one line.
    const lock = `${file}.save.lock`;
    const release = ((): (() => void) | null => {
      try { mkdirSync(dirname(lock), { recursive: true }); return acquireLockSync(lock, { breakDeadHolder: true, staleMs: SAVE_LOCK_STALE_MS, maxTries: force ? SAVE_LOCK_TRIES_LAST : 1, retryBusyMs: force ? 25 : 0 }); }
      catch (e) {
        walk.savesSkipped++;
        try { getDefaultLogStore()?.insertBatch([{ surface: 'judge-butler', rec: { ts: new Date().toISOString(), category: 'judge-butler.pr-facts', event: 'save-skipped', level: 'warn', data: { lock, why: String(e instanceof Error ? e.message : e).slice(0, 200) } } }]); } catch { /* unavailable telemetry cannot change a verdict */ }
        return null;
      }
    })();
    if (!release) return;
    try {
    if (!ownFile || fileMark(file) !== ownFile) try {
      const disk = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { v?: number; epoch?: string | null; policy?: string; pass?: number; scenes?: unknown; checks?: Record<string, Checked>; receiptMarks?: Record<string, ReceiptMark>; cursor?: number } : {};
      // A different registry or rules appeared since this instance loaded: never roll it back.
      if (loadedDisk !== diskIdentity(disk) && (disk.v !== (opts.rulesRoot ? 3 : FILE_VERSION) || disk.epoch !== epochOf() || (opts.rulesRoot && disk.policy !== snapshotPolicy) || (opts.scenes && changedScenes(disk.scenes, scenesOf())?.size !== 0))) return;
      if (disk.v === (opts.rulesRoot ? 3 : FILE_VERSION) && disk.epoch === epochOf() && (!opts.scenes || changedScenes(disk.scenes, scenesOf())?.size === 0)) {
        pass = Math.max(pass, disk.pass ?? 0);
        const merged = { ...(disk.checks ?? {}) };
        for (const key of checkUpdates) {
          if (checks[key]) merged[key] = checks[key]!;
          else delete merged[key];
        }
        checks = merged;
        const mergedMarks = { ...(disk.receiptMarks ?? {}) };
        for (const key of receiptUpdates) {
          if (receiptMarks[key]) mergedMarks[key] = receiptMarks[key]!;
          else delete mergedMarks[key];
        }
        receiptMarks = mergedMarks;
        if (!cursorChanged) cursor = disk.cursor;
      }
    } catch { /* an unreadable file has nothing to keep */ }
    try {
      const scenes = opts.scenes ? scenesOf() : undefined;
      if (opts.scenes && !scenes) return; // no registry to stamp the rows with = do not persist
      const sortedScenes = scenes ? [...scenes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) : undefined;
      const version = opts.rulesRoot ? 3 : FILE_VERSION;
      const policy = snapshotPolicy;
      let scenesDigest: string | undefined;
      if (sortedScenes && scenesDir && touched.size) {
        const text = JSON.stringify(sortedScenes);
        scenesDigest = sceneHash(text);
        mkdirSync(scenesDir, { recursive: true });
        const path = join(scenesDir, `${scenesDigest}.json`);
        // Always replace corrupt existing content; publish the whole list before any row.
        let good = false;
        try { good = sceneHash(readFileSync(path, 'utf8')) === scenesDigest; } catch { /* absent */ }
        if (!good) {
          const temp = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
          writeFileSync(temp, text);
          renameSync(temp, path);
        }
      }
      if (!existsSync(file) && existsSync(rowsDir)) rmSync(rowsDir, { recursive: true, force: true });
      mkdirSync(rowsDir, { recursive: true });
      if (legacyRows) {
        for (const [k, lr] of Object.entries(legacyRows)) {
          const lpr = Number(k);
          if (!Number.isSafeInteger(lpr) || lpr <= 0 || touched.has(lpr) || existsSync(join(rowsDir, `${lpr}.json`))) continue;
          if (acceptStoredRow(lpr, lr, legacyIsOld)) touched.add(lpr);
        }
        legacyRows = undefined;
      }
      // A migration is representation-only: retain the original row and its original index,
      // never the current index, and skip a row changed since it was read.
      const published = new Set<string>();
      for (const [pr, migration] of migrations) {
        if (touched.has(pr) || !scenesDir) continue;
        const rowPath = join(rowsDir, `${pr}.json`);
        if (readFileSync(rowPath, 'utf8') !== migration.text) continue;
        const listText = JSON.stringify(migration.scenes), digest = sceneHash(listText);
        mkdirSync(scenesDir, { recursive: true });
        const listPath = join(scenesDir, `${digest}.json`);
        let good = false;
        try { good = published.has(digest) || sceneHash(readFileSync(listPath, 'utf8')) === digest; } catch { /* absent */ }
        if (!good) {
          const tmp = `${listPath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
          writeFileSync(tmp, listText); renameSync(tmp, listPath);
        }
        published.add(digest);
        const row = JSON.parse(migration.text) as StoredRow;
        // null is an old-reader fence: changedScenes(null, ...) is unknown, never unchanged.
        row.scenes = null; row.scenesDigest = digest;
        const tmp = `${rowPath}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(row)); renameSync(tmp, rowPath);
      }
      migrations.clear();
      for (const pr of touched) {
        if (!Number.isSafeInteger(pr) || pr <= 0) continue;
        const rowPath = join(rowsDir, `${pr}.json`);
        const r = rows.get(pr);
        if (r) {
          const { binding: _b, ...facts } = r.facts;
          const rowOut: StoredRow = { land: r.land, review: r.review, pass: r.pass, facts: facts as PrFacts, ...(r.ownChangeMain ? { ownChangeMain: r.ownChangeMain } : {}), ...(r.rules ? { rules: r.rules, rulesSeal: r.rulesSeal } : {}), ...(scenesDigest ? { scenes: null, scenesDigest } : {}) };
          const rowTemp = `${rowPath}.${process.pid}.tmp`;
          writeFileSync(rowTemp, JSON.stringify(rowOut));
          renameSync(rowTemp, rowPath);
        } else {
          rmSync(rowPath, { force: true });
        }
      }
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      // The folder is listed once: asking for each of 4,800 rows by itself was more than half of a save, and a round saves about a hundred times (12-29).
      const kept = new Set(readdirSync(rowsDir));
      for (const key of Object.keys(checks)) if (!kept.has(`${key}.json`)) delete checks[key];
      writeFileSync(temp, JSON.stringify({ v: version, epoch: epochOf(), ...(policy ? { policy } : {}), pass, checks, receiptMarks, ...(cursor ? { cursor } : {}), ...(sortedScenes ? { scenes: sortedScenes } : {}) }));
      const written = fileMark(temp);
      renameSync(temp, file);
      ownFile = written;
      loadedDisk = diskIdentity({ v: version, epoch: epochOf(), ...(policy ? { policy } : {}), ...(sortedScenes ? { scenes: sortedScenes } : {}) });
      // Inspect only the tail of each row. Digest is the final field we write; an
      // unreadable or unrecognised row makes collection conservative.
      if (collectLists && scenesDir && existsSync(scenesDir)) {
        walk.sceneCollectionScans++;
        try {
          const referenced = new Set<string>();
          for (const name of readdirSync(rowsDir)) {
            if (!/^[1-9][0-9]*\.json$/.test(name)) continue;
            const path = join(rowsDir, name), size = statSync(path).size;
            walk.sceneCollectionRows++;
            const fd = openSync(path, 'r');
            let tail: string;
            try {
              const buf = Buffer.alloc(Math.min(size, 256));
              if (readSync(fd, buf, 0, buf.length, size - buf.length) !== buf.length) throw new Error('short row');
              tail = buf.toString('utf8');
            } finally { closeSync(fd); }
            const match = /"scenesDigest":"([a-f0-9]{64})"\}$/.exec(tail);
            if (match) referenced.add(match[1]!);
            else throw new Error('unknown row');
          }
          for (const name of readdirSync(scenesDir)) {
            const match = /^([a-f0-9]{64})\.json$/.exec(name);
            if (match && !referenced.has(match[1]!)) rmSync(join(scenesDir, name), { force: true });
          }
        } catch { /* when in doubt keep every list */ }
      }
      sceneCollectionPending = !collectLists;
      dirty = false; checkUpdates.clear(); receiptUpdates.clear(); cursorChanged = false; savedAt = now();
    } catch { /* cache only */ }
    } finally { release(); }
  };
  /** The row whose head and generation still match the ledgers (mutable evidence is not checked here). */
  const current = (pr: number, d: CollectorDeps): Row | undefined => {
    loadPr(pr);
    const row = rows.get(pr);
    if (!row || !d.merged.has(pr)) return;
    if (d.ownChangeMain) {
      let main: string | null;
      try { main = d.ownChangeMain(); } catch { main = null; }
      // Main moves many times during one pass over the PRs: asking for the very same commit dropped every row (12-27: 36 of 4,581 were used).
      if (!main || !row.ownChangeMain || (row.ownChangeMain !== main && !d.ownChangeSettled?.(row.ownChangeMain, d.merged.get(pr)))) return;
    }
    if (d.cacheDir) {
      const meta = readMetaPr(join(d.cacheDir, 'pr-meta.json'), pr);
      if (meta && meta.head === row.facts.landedHead && meta.body !== row.facts.body) return;
    }
    const ledger = d.landedHead(pr);
    if ((ledger ?? undefined) !== row.facts.ledgerHead || (ledger ?? d.mergedHead?.(pr) ?? null) !== row.facts.landedHead) return;
    const stamp = generation(pr);
    if (!stamp || stamp.land !== row.land || stamp.review !== row.review) {
      if (checks[String(pr)]) { delete checks[String(pr)]; checkUpdates.add(String(pr)); dirty = true; }
      return;
    }
    const landing = landingReaderOf(d), commit = d.merged.get(pr)!;
    if (landing) {
      const facts = factsOfLanding(row.facts, commit, () => landing(pr, commit));
      if (!facts) return;
      row.facts = facts;
    }
    return row;
  };
  return {
    path: () => file,
    walkStats: () => ({ ...walk }),
    rulesRoot: () => opts.rulesRoot,
    track<T>(run: () => T): T { return withRuleReads(opts.rulesRoot, run); },
    capture<T>(run: () => T): { value: T; rules: RuleReads | null } {
      return withRuleReads(opts.rulesRoot, () => { const value = run(); return { value, rules: currentRuleReads() }; });
    },
    publishRules<T>(rules: RuleReads | undefined, run: () => T): T | undefined {
      if (opts.rulesRoot && (!docs || !readsMatch(rules, docs))) return undefined;
      return withRecordedRuleReads(rules ?? {}, run);
    },
    token(pr: number): string {
      loadPr(pr);
      const row = rows.get(pr), scenes = scenesOf();
      // A check does not change the facts, so it must not invalidate a refresh job.
      // Only registrations this PR can read belong to its generation. Unknown facts remain conservative.
      const paths = row && scenes ? loadSimEvidencePolicy().scenePaths : [];
      const relevant = scenes && row ? [...scenes].filter(([id, world]) => sceneSensitive(row.facts, new Map([[id, world]]), paths)) : scenes ? [...scenes] : null;
      return JSON.stringify([epochOf(), generation(pr), row?.pass ?? null, digestOf(relevant?.sort())]);
    },
    /** Reuse is cheap; due rows re-read mutable evidence before serving while their refresh waits. */
    cached(pr: number, d: CollectorDeps, ready = true) {
      const start = performance.now(), row = current(pr, d);
      const beforeMark = !ready ? (() => { try { return d.receiptMark?.(pr); } catch { return undefined; } })() : undefined;
      const valid = row && (ready || stillValid(row.facts, d, (() => {
        try { return !!row.receiptMark && row.receiptMark === d.receiptMark?.(pr); } catch { return false; }
      })()));
      if (row && valid && !ready) {
        const afterMark = (() => { try { return d.receiptMark?.(pr); } catch { return undefined; } })();
        if (beforeMark && beforeMark === afterMark) {
          row.receiptMark = beforeMark;
          receiptMarks[String(pr)] = { mark: beforeMark, head: row.facts.landedHead!, rowPass: row.pass, land: row.land, review: row.review };
          receiptUpdates.add(String(pr));
        }
        checks[String(pr)] = { pass, rowPass: row.pass, land: row.land, review: row.review }; checkUpdates.add(String(pr)); dirty = true; }
      const facts = row && valid ? rebind(pr, row.facts, d) : undefined;
      report({ phase: 'collect', pr, head: d.landedHead(pr), outcome: facts ? 'hit' : 'miss', ms: performance.now() - start });
      return facts;
    },
    /** JUDGE-CACHE-MISS-UNCHANGED-HEAD: one budgeted collect pass starts — the counter the inactive refresh is measured in. */
    hitRatio: () => hits + misses ? hits / (hits + misses) : null,
    beginPass(): number { loadHeader(); pass++; dirty = true; return pass; },
    /** active = nothing reusable (new · moved head · changed ledgers) · due = unchanged but its refresh is due · reuse = serve the row. */
    tier(pr: number, d: CollectorDeps, cheapOnly = false): 'active' | 'due' | 'reuse' {
      const row = current(pr, d);
      // A deferred proof keeps its other facts visible and is retried on the next pass.
      if (!row || row.facts.mainReceiptProof || (row.facts.mainReceiptCheck?.accepted === false && ['main-receipt-budget', 'main-receipt-read-too-long'].includes(row.facts.mainReceiptCheck.reason)) || newReceipt(row, d, cheapOnly, mark => {
        receiptMarks[String(pr)] = { mark, head: row.facts.landedHead!, rowPass: row.pass, land: row.land, review: row.review };
        receiptUpdates.add(String(pr)); dirty = true;
      })) return 'active';
      const checked = checks[String(pr)];
      const last = Math.max(row.pass, checked?.pass ?? 0);
      return pass - last < refreshTicks + (checked ? pr % refreshTicks : 0) ? 'reuse' : 'due';
    },
    begin(pr: number, phase: Outcome['phase'] = 'collect', mainReader?: () => string | null, settled: (then: string) => boolean = () => false) {
      loadPr(pr);
      const start = performance.now();
      const stamp = generation(pr);
      const readMain = () => { try { return mainReader?.() ?? null; } catch { return null; } };
      const main = mainReader ? readMain() : undefined;
      return (facts: PrFacts, complete: boolean) => {
        const prior = rows.get(pr);
        const rules = opts.rulesRoot ? currentRuleReads() : null;
        touched.add(pr);
        delete receiptMarks[String(pr)]; receiptUpdates.add(String(pr));
        delete checks[String(pr)]; checkUpdates.add(String(pr));
        rows.delete(pr);
        if (complete && (!mainReader || (!!main && (readMain() === main || settled(main)))) && stamp && facts.landedHead && facts.files && !facts.carried && !facts.diffReadFailed && !facts.landingFilesUnread && (!opts.rulesRoot || (rules && docs && readsMatch(rules, docs)))) {
          rows.set(pr, { ...stamp, facts, pass, checked: true, bound: true, ...(main ? { ownChangeMain: main } : {}), ...(rules ? { rules, rulesSeal: seal(rules) } : {}) });
        } else if (!facts.diffReadFailed && prior && stamp && facts.landedHead && prior.facts.landedHead === facts.landedHead && prior.facts.ledgerHead === facts.ledgerHead && prior.land === stamp.land && prior.review === stamp.review) {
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
      // Reviews can change outside the ledgers even after this process checked the row; never reuse stale review facts.
      if ((final || !row.checked) ? !stillValid(row.facts, d) : !securityAndReviewStillValid(row.facts, d)) { rows.delete(pr); return; }
      row.checked = true;
      if (!row.bound) {
        const facts = rebind(pr, row.facts, d);
        if (!facts) return;
        row.facts = facts; row.bound = true;
      }
      report({ phase, pr, head: row.facts.landedHead, outcome: 'hit', ms: performance.now() - start });
      return row.facts;
    },
    sweepCursor() { loadHeader(); return cursor; },
    setSweepCursor(pr: number | undefined) { cursor = pr; cursorChanged = true; dirty = true; },
    flush(force = false) { save(force); },
    /** Written for sure, but the lists that no row names any more stay for the next `flush(true)`: finding them opens every saved row (12-29: 3 s of each 15 PRs). */
    flushRows() { save(true, false, false); },
    flushSlice() { save(false, true); },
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
function newReceipt(row: Row, d: CollectorDeps, cheapOnly = false, remember: (mark: string) => void = () => {}): boolean {
  const f = row.facts;
  if (!f.landedHead) return false;
  // A red receipt whose tests cannot be counted (the merge with main failed) can still be helped by a new one; counted good tests cannot.
  const counted = f.receipt?.focused && 'fail' in f.receipt.focused && f.receipt.focused.fail === 0 && f.receipt.focused.pass > 0;
  if (f.receipt?.focusedExit === 0 && (counted || !/(?:^|\/)PREGATE-RED\//u.test(f.receipt.dir))) return false;
  try {
    // Asking costs git and ssh calls per PR (12-25: 771 PRs, 114 s of every round, none changed). Folders that did not change since the
    // same answer hold nothing new; the refresh every `inactive_refresh_ticks` passes still asks in full. Read before the receipt is.
    const mark = (() => { try { return d.receiptMark?.(f.pr) ?? undefined; } catch { return undefined; } })();
    if (mark && row.receiptMark === mark) return false;
    if (cheapOnly) return true;
    if (JSON.stringify(d.receipt(f.pr, f.landedHead) ?? null) !== JSON.stringify(f.receipt ?? null)) return true;
    row.receiptMark = mark;
    if (mark) remember(mark);
    return false;
  } catch { return false; }
}

/** A persisted row's cell binding is recomputed against this tick's cells (same meta cache and rule as the collector). */
function rebind(pr: number, f: PrFacts, d: CollectorDeps): PrFacts | null {
  if (!d.cells) return { ...f, binding: null };
  const meta = d.cacheDir ? readMetaPr(join(d.cacheDir, 'pr-meta.json'), pr) : undefined;
  if (!meta || meta.head !== f.landedHead) return null;
  const binding = bindingOf(pr, meta, { cells: d.cells, ...(d.pipelineCells ? { pipeline: d.pipelineCells } : {}), ...(d.trail ? { trail: d.trail } : {}), ...(d.policy ? { policy: d.policy } : {}) });
  return { ...f, binding };
}

function stillValid(f: PrFacts, d: CollectorDeps, skipReceipt = false) {
  const { pr, landedHead: head } = f;
  if (!head) return false;
  try {
    if ((!skipReceipt && !isDeepStrictEqual(d.receipt(pr, head), f.receipt)) ||
        (!f.receipt && (d.olderReceiptHead?.(pr, head) ?? null) !== (f.olderReceiptHead ?? null)) ||
        !isDeepStrictEqual(d.security(pr, head), f.securityFindings) ||
        !!d.securityPostLand?.() !== !!f.securityPostLand) return false;
    if (d.terra && f.files && security4Hits(f.files).length &&
        (d.terra(pr, head)?.verdict || null) !== (f.terraVerdict ?? null)) return false;
    return reviewStillValid(f, d);
  } catch { return false; }
}

function reviewStillValid(f: PrFacts, d: CollectorDeps): boolean {
  if (!f.landedHead) return false;
  try {
    const review = d.contractReview?.(f.pr, f.landedHead);
    return (['reviewCoreClear', 'securityClear', 'reviewCarriedFrom', 'reviewCarryWhy', 'reviewSceneAbsent', 'reviewOpenCore', 'reviewEdgeRuled', 'reviewMarkedEdges', 'reviewFirstRound'] as const)
      .every(key => isDeepStrictEqual(review?.[key], f[key]));
  } catch { return false; }
}

function securityAndReviewStillValid(f: PrFacts, d: CollectorDeps): boolean {
  if (!f.landedHead) return false;
  try {
    return isDeepStrictEqual(d.security(f.pr, f.landedHead), f.securityFindings) && reviewStillValid(f, d);
  } catch { return false; }
}
