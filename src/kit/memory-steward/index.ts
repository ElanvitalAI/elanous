// kit/memory-steward — MEMORY-STEWARD-LOOP (0.4.2 P0): out-of-turn sleep-time memory consolidation ⊕ canary recall verification.
//
// S: coordinator seat memories (OP · BRD · TC · JUD) accumulate duplicate cards, superseded directives, and expired cards across
//    sessions; MEMORY.md grows past its cap and stale entries leak into turn recall.
// C: consolidation must run OUT-OF-TURN as a shared loop-agent executor kind (memory-steward.observe), never blocking turns,
//    never losing valid information, and never corrupting existing cards on read/write failures, concurrency, or mid-run crashes.
// A: pure pack/policy parsing ⊕ atomic per-seat lock (stale-lock crash recovery) ⊕ lossless dedup (N→1) ⊕ superseded/expired
//    invalidation & archival ⊕ cap-compliant MEMORY.md core block rewrite ⊕ rollback on write failure ⊕ canary recall quiz.
//
// 세 얼굴: 관측 = <home>/memory-steward.json (per-seat consolidation counts · canary_recall_hit_rate · stale_cards · errors)
//   / 판단 근거 = policy thresholds from agent.yaml policies: (canary_recall_hit_rate_min · stale_cards_max · core_block caps)
//   / 수복과 인계 = atomic lock + snapshot rollback on write error + orphan temp cleanup on restart; breach → one L0 card.
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { CROWN_CARD_PREFIX, expiryOfDescription } from '../crown-directive/index.js';
import { extractKeywords, writeFileDurable } from '../../memory.js';
import {
  buildSeatMemoryIndexBlock, parseSeatMemoryText, readSeatMemoryIndex, recallSeatMemoriesForTurn,
  SEAT_MEMORY_INDEX_FILE, seatMemoryIndexLine, type SeatMemoryEntry,
} from '../../seat-memory/seat-memory.js';
import { renderTriageRecord } from '../../memory-triage/write-gate.js';

export { MEMORY_STEWARD_POLICY_NAMES } from './policy-names.js';

export interface MemoryStewardPack {
  readonly seats: readonly string[];
  readonly cardKind: string;
  readonly archiveDir: string;
  readonly lockFile: string;
  readonly stateFile: string;
  /** Optional regex whose 1st capture group is a time-stamped series family (e.g. `mail-digest-TC` of
   *  `mail-digest-TC-20261203-1334`) — absent = no series retention. Vocabulary, so it lives in the pack. */
  readonly seriesNamePattern?: string;
}

export interface MemoryStewardPolicy {
  readonly canaryRecallHitRateMin: number;
  readonly staleCardsMax: number;
  readonly coreBlockMaxLines: number;
  readonly coreBlockMaxBytes: number;
  readonly lockStaleSec: number;
  readonly maxCardBytes: number;
  readonly maxSeatsPerTick: number;
  readonly dedupSimilarityFloor: number;
  /** Newest cards kept per time-stamped series family; older ones are archived (lossless, `_steward_archive/series-*`). */
  readonly seriesKeepLatest?: number;
}

export interface MemoryStewardKpi {
  readonly canary_recall_hit_rate: number;
  readonly stale_cards: number;
  readonly core_block_within_cap: number;
  readonly seats_checked: number;
  readonly seats_failed: number;
}

export interface CanaryQuestion {
  readonly id: string;
  readonly query: string;
  readonly expectedCard: string;
  /** Cards that answer the same question equally (same query signature) — recalling any of them is a hit. */
  readonly acceptCards?: readonly string[];
}

export interface CanarySeatResult {
  readonly seat: string;
  readonly total: number;
  readonly hits: number;
  readonly hitRate: number;
  readonly staleExposed: number;
  readonly coreBlockWithinCap: boolean;
  readonly indexLines: number;
  readonly indexBytes: number;
  readonly missed: readonly string[];
}

export interface SeatConsolidationError {
  readonly stage: 'lock' | 'read' | 'write' | 'canary';
  readonly file?: string;
  readonly message: string;
}

export interface SeatConsolidationResult {
  readonly seat: string;
  readonly ok: boolean;
  readonly skipped?: 'lock-held' | 'empty';
  readonly rolledBack: boolean;
  readonly recoveredCrash: boolean;
  readonly scanned: number;
  readonly deduplicated: number;
  readonly supersededArchived: number;
  readonly expiredArchived: number;
  readonly seriesArchived?: number;
  readonly activeSurviving: number;
  readonly oversizedSkipped: number;
  readonly staleRemaining: number;
  readonly coreBlockWithinCap: boolean;
  readonly canary: CanarySeatResult;
  readonly errors: readonly SeatConsolidationError[];
}

export interface MemoryStewardState {
  kpi: MemoryStewardKpi;
  lastRunAt: string | null;
  /** Start of the current KPI breach episode (null = not breached) — the L0 alert key, so one card per episode. */
  breachSince?: string | null;
  seats: Record<string, {
    ok: boolean;
    at: string;
    deduplicated: number;
    supersededArchived: number;
    expiredArchived: number;
    seriesArchived?: number;
    activeSurviving: number;
    staleRemaining: number;
    canaryHitRate: number;
    coreBlockWithinCap: boolean;
    recoveredCrash: boolean;
    errors: readonly SeatConsolidationError[];
  }>;
  failures: Array<{ at: string; seat: string; stage: string; message: string }>;
}

/** Injectable filesystem hooks for deterministic fault injection (read failure · write failure · crash mid-write). */
export interface StewardFsOps {
  readFile(path: string): string;
  writeFile(path: string, content: string): void;
  renameFile(from: string, to: string): void;
  unlinkFile(path: string): void;
  mkdir(path: string): void;
  readdir(path: string): string[];
  exists(path: string): boolean;
  statMtimeMs(path: string): number;
  isRegularFile(path: string): boolean;
}

export const defaultStewardFs = (): StewardFsOps => ({
  readFile: (p) => readFileSync(p, 'utf8'),
  writeFile: (p, c) => writeFileDurable(p, c),
  renameFile: (from, to) => renameSync(from, to),
  unlinkFile: (p) => unlinkSync(p),
  mkdir: (p) => { mkdirSync(p, { recursive: true }); },
  readdir: (p) => (existsSync(p) ? readdirSync(p) : []),
  exists: (p) => existsSync(p),
  statMtimeMs: (p) => { try { return lstatSync(p).mtimeMs; } catch { return 0; } },
  isRegularFile: (p) => { try { return lstatSync(p).isFile(); } catch { return false; } },
});

const SEAT_RE = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const SAFE_NAME_RE = /^[A-Za-z0-9._-]+$/u;
const SUPERSEDES_RE = /(?:대체|supersedes)\s*:\s*([A-Za-z0-9_.-]+)/giu;
const HEADING_RE = /^#{1,6}\s/u;
const TMP_PREFIX = '.steward.tmp.';

export function parseMemoryStewardPack(yamlText: string): { pack: MemoryStewardPack | null; errors: string[] } {
  const errors: string[] = [];
  let doc: Record<string, unknown> | null = null;
  try {
    const raw = parse(yamlText);
    doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch (e) {
    return { pack: null, errors: [`bad yaml: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!doc) return { pack: null, errors: ['pack must be a YAML mapping'] };
  const rawSeats = Array.isArray(doc.seats) ? doc.seats : [];
  const seats: string[] = [];
  for (const s of rawSeats) {
    const norm = typeof s === 'string' ? s.trim().toUpperCase() : '';
    if (!SEAT_RE.test(norm)) errors.push(`invalid seat id: ${String(s)}`);
    else if (!seats.includes(norm)) seats.push(norm);
  }
  if (seats.length === 0) errors.push('seats must contain at least one valid seat id');
  const cardKind = typeof doc.card_kind === 'string' && doc.card_kind.trim() ? doc.card_kind.trim() : '';
  if (!cardKind) errors.push('card_kind is required');
  const archiveDir = typeof doc.archive_dir === 'string' && SAFE_NAME_RE.test(doc.archive_dir.trim()) ? doc.archive_dir.trim() : '';
  if (!archiveDir) errors.push('archive_dir must be a safe directory name');
  const lockFile = typeof doc.lock_file === 'string' && SAFE_NAME_RE.test(doc.lock_file.trim()) ? doc.lock_file.trim() : '';
  if (!lockFile) errors.push('lock_file must be a safe file name');
  const stateFile = typeof doc.state_file === 'string' && SAFE_NAME_RE.test(doc.state_file.trim()) ? doc.state_file.trim() : '';
  if (!stateFile) errors.push('state_file must be a safe file name');
  let seriesNamePattern: string | undefined;
  if (doc.series_name_pattern !== undefined) {
    const raw = typeof doc.series_name_pattern === 'string' ? doc.series_name_pattern.trim() : '';
    try {
      if (!raw || !/\((?!\?)/u.test(raw)) throw new Error('needs one capture group');
      new RegExp(raw, 'u');
      seriesNamePattern = raw;
    } catch (e) {
      errors.push(`series_name_pattern invalid: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (errors.length > 0) return { pack: null, errors };
  return { pack: { seats, cardKind, archiveDir, lockFile, stateFile, ...(seriesNamePattern ? { seriesNamePattern } : {}) }, errors: [] };
}

export function memoryStewardPolicy(readNum: (name: string) => number): MemoryStewardPolicy {
  return {
    canaryRecallHitRateMin: readNum('canary_recall_hit_rate_min'),
    staleCardsMax: readNum('stale_cards_max'),
    coreBlockMaxLines: readNum('core_block_max_lines'),
    coreBlockMaxBytes: readNum('core_block_max_bytes'),
    lockStaleSec: readNum('lock_stale_sec'),
    maxCardBytes: readNum('max_card_bytes'),
    maxSeatsPerTick: readNum('max_seats_per_tick'),
    dedupSimilarityFloor: readNum('dedup_similarity_floor'),
    seriesKeepLatest: readNum('series_keep_latest'),
  };
}

export function emptyStewardState(): MemoryStewardState {
  return {
    kpi: { canary_recall_hit_rate: 1, stale_cards: 0, core_block_within_cap: 1, seats_checked: 0, seats_failed: 0 },
    lastRunAt: null,
    seats: {},
    failures: [],
  };
}

export function readStewardState(home: string, stateFile = 'memory-steward.json'): MemoryStewardState {
  const path = join(home, stateFile);
  if (!existsSync(path)) return emptyStewardState();
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<MemoryStewardState>;
    return {
      kpi: parsed.kpi ?? emptyStewardState().kpi,
      lastRunAt: typeof parsed.lastRunAt === 'string' ? parsed.lastRunAt : null,
    breachSince: typeof parsed.breachSince === 'string' ? parsed.breachSince : null,
      seats: parsed.seats && typeof parsed.seats === 'object' ? parsed.seats : {},
      failures: Array.isArray(parsed.failures) ? parsed.failures : [],
    };
  } catch {
    return emptyStewardState();
  }
}

export function writeStewardState(home: string, state: MemoryStewardState, stateFile = 'memory-steward.json'): void {
  mkdirSync(home, { recursive: true });
  writeFileDurable(join(home, stateFile), `${JSON.stringify(state, null, 2)}\n`);
}

// ── Lock with stale/crash recovery ────────────────────────────────────────────────────────────────────────────────────

export interface LockRecord {
  readonly pid: number;
  readonly token: string;
  readonly acquiredAt: string;
  readonly stage: 'acquired' | 'writing';
}

export interface LockAcquireResult {
  readonly acquired: boolean;
  readonly recoveredCrash: boolean;
  readonly token?: string;
  readonly holder?: LockRecord;
  readonly error?: string;
}

export function acquireSeatLock(dir: string, lockFile: string, now: Date, lockStaleSec: number): LockAcquireResult {
  const lockPath = join(dir, lockFile);
  const token = createHash('sha256').update(`${process.pid}:${now.getTime()}:${Math.random()}`).digest('hex').slice(0, 12);
  const payload: LockRecord = { pid: process.pid, token, acquiredAt: now.toISOString(), stage: 'acquired' };
  const tryCreate = (): boolean => {
    try {
      mkdirSync(dir, { recursive: true });
      const fd = openSync(lockPath, 'wx');
      try { writeSync(fd, JSON.stringify(payload)); } finally { closeSync(fd); }
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'EEXIST') return false;
      throw e;
    }
  };
  try {
    if (tryCreate()) return { acquired: true, recoveredCrash: false, token };
    let holder: LockRecord | undefined;
    let isStale = false;
    try {
      const raw = readFileSync(lockPath, 'utf8');
      holder = JSON.parse(raw) as LockRecord;
      const ageMs = now.getTime() - Date.parse(holder.acquiredAt);
      isStale = !Number.isFinite(ageMs) || ageMs >= lockStaleSec * 1000;
    } catch {
      // Corrupt / truncated lock from crash mid-write → recoverable
      isStale = true;
    }
    if (!isStale) return { acquired: false, recoveredCrash: false, ...(holder ? { holder } : {}) };
    try { unlinkSync(lockPath); } catch { /* raced with another cleaner */ }
    if (tryCreate()) return { acquired: true, recoveredCrash: true, token };
    return { acquired: false, recoveredCrash: false, ...(holder ? { holder } : {}) };
  } catch (e) {
    return { acquired: false, recoveredCrash: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function updateLockStage(dir: string, lockFile: string, token: string, now: Date, stage: 'acquired' | 'writing'): void {
  const lockPath = join(dir, lockFile);
  const payload: LockRecord = { pid: process.pid, token, acquiredAt: now.toISOString(), stage };
  writeFileSync(lockPath, JSON.stringify(payload));
}

export function releaseSeatLock(dir: string, lockFile: string, token: string): void {
  const lockPath = join(dir, lockFile);
  try {
    const current = JSON.parse(readFileSync(lockPath, 'utf8')) as Partial<LockRecord>;
    if (current.token === token) unlinkSync(lockPath);
  } catch { /* already gone or replaced */ }
}

function cleanupOrphanTemps(dir: string, fs: StewardFsOps): number {
  let cleaned = 0;
  for (const name of fs.readdir(dir)) {
    if (!name.startsWith(TMP_PREFIX)) continue;
    try { fs.unlinkFile(join(dir, name)); cleaned += 1; } catch { /* best-effort */ }
  }
  return cleaned;
}

// ── Pure Consolidation Planning ───────────────────────────────────────────────────────────────────────────────────────

export interface LoadedCard {
  readonly entry: SeatMemoryEntry;
  readonly rawText: string;
  readonly mtimeMs: number;
  readonly bytes: number;
}

export interface ConsolidationPlan {
  readonly survivors: readonly { entry: SeatMemoryEntry; changed: boolean }[];
  readonly duplicateArchives: readonly LoadedCard[];
  readonly supersededArchives: readonly LoadedCard[];
  readonly expiredArchives: readonly LoadedCard[];
  readonly seriesArchives?: readonly LoadedCard[];
  readonly oversized: readonly LoadedCard[];
  readonly supersededNames: ReadonlySet<string>;
  readonly expiredNames: ReadonlySet<string>;
  readonly seriesNames?: ReadonlySet<string>;
  readonly duplicateNames: ReadonlySet<string>;
}

const normalizeForFingerprint = (s: string): string =>
  s.toLowerCase().replace(/[\r\n]+/g, ' ').replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim();

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function isDuplicatePair(a: SeatMemoryEntry, b: SeatMemoryEntry, similarityFloor: number): boolean {
  if (a.type !== b.type) return false;
  const bodyA = normalizeForFingerprint(a.body);
  const bodyB = normalizeForFingerprint(b.body);
  if (bodyA && bodyA === bodyB) return true;
  const descA = normalizeForFingerprint(a.description);
  const descB = normalizeForFingerprint(b.description);
  if (descA && descA === descB && bodyA && bodyB && (bodyA.includes(bodyB) || bodyB.includes(bodyA))) return true;
  const tokA = new Set(extractKeywords(`${a.description} ${a.body}`));
  const tokB = new Set(extractKeywords(`${b.description} ${b.body}`));
  return tokA.size > 1 && tokB.size > 1 && jaccard(tokA, tokB) >= similarityFloor;
}

function extractSupersededTargets(entry: SeatMemoryEntry): string[] {
  const out: string[] = [];
  for (const m of entry.body.matchAll(SUPERSEDES_RE)) {
    const raw = (m[1] ?? '').trim().replace(/\.md$/iu, '');
    if (raw) out.push(raw);
  }
  return out;
}

function renderCard(entry: SeatMemoryEntry): string {
  const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim();
  const missing = entry.links.filter(link => !entry.body.includes(`[[${link}]]`));
  const body = missing.length > 0 ? `${entry.body.trimEnd()}\n\n관련: ${missing.map(l => `[[${l}]]`).join(' ')}` : entry.body.trimEnd();
  const triage = entry.triage ? [`triage: ${renderTriageRecord(entry.triage)}`] : [];
  const source = entry.source ? [`source: ${oneLine(entry.source)}`] : [];
  const pinned = entry.pinned ? ['pinned: true'] : [];
  return ['---', `name: ${oneLine(entry.name)}`, `description: ${oneLine(entry.description)}`, `type: ${entry.type}`, ...source, ...pinned, ...triage, '---', '', body, ''].join('\n');
}

function mergeDuplicateGroup(group: readonly LoadedCard[]): { survivor: SeatMemoryEntry; changed: boolean; dropped: LoadedCard[] } {
  const sorted = [...group].sort((a, b) =>
    Number(Boolean(b.entry.pinned)) - Number(Boolean(a.entry.pinned))
    || b.mtimeMs - a.mtimeMs
    || a.entry.name.localeCompare(b.entry.name),
  );
  const primary = sorted[0]!;
  const dropped = sorted.slice(1);
  if (dropped.length === 0) return { survivor: primary.entry, changed: false, dropped: [] };

  const links = [...new Set([...primary.entry.links, ...dropped.flatMap(d => d.entry.links)])];
  const pinned = primary.entry.pinned || dropped.some(d => d.entry.pinned);
  const primaryNormLines = new Set(primary.entry.body.split('\n').map(normalizeForFingerprint).filter(Boolean));
  const extraLines: string[] = [];
  for (const dup of dropped) {
    for (const line of dup.entry.body.split('\n')) {
      const norm = normalizeForFingerprint(line);
      if (norm && !primaryNormLines.has(norm)) {
        primaryNormLines.add(norm);
        extraLines.push(line.trim());
      }
    }
  }
  const mergedBody = extraLines.length > 0 ? `${primary.entry.body.trimEnd()}\n${extraLines.join('\n')}` : primary.entry.body;
  const totalCount = (primary.entry.triage?.count ?? 1) + dropped.reduce((sum, d) => sum + (d.entry.triage?.count ?? 1), 0);
  const triage = primary.entry.triage
    ? { ...primary.entry.triage, count: totalCount }
    : undefined;
  const merged: SeatMemoryEntry = {
    ...primary.entry,
    body: mergedBody,
    links,
    ...(pinned ? { pinned: true } : {}),
    ...(triage ? { triage } : {}),
  };
  const changed = renderCard(merged) !== primary.rawText;
  return { survivor: merged, changed, dropped };
}

/** Series retention options — the pack's family pattern ⊕ the policy's keep count. */
export interface SeriesRetention { readonly pattern: string; readonly keepLatest: number }

export function seriesRetentionOf(pack: Pick<MemoryStewardPack, 'seriesNamePattern'>, policy: Pick<MemoryStewardPolicy, 'seriesKeepLatest'>): SeriesRetention | undefined {
  return pack.seriesNamePattern && policy.seriesKeepLatest !== undefined ? { pattern: pack.seriesNamePattern, keepLatest: policy.seriesKeepLatest } : undefined;
}

/** Split a pool into (kept, archived) by time-stamped series family: per family keep the newest `keepLatest` (name order —
 *  the stamp is in the name — then mtime); pinned and crown- cards are never archived and do not use a slot. */
function splitSeries(pool: readonly LoadedCard[], series: SeriesRetention | undefined): { kept: LoadedCard[]; archived: LoadedCard[] } {
  if (!series || !Number.isFinite(series.keepLatest) || series.keepLatest < 0) return { kept: [...pool], archived: [] };
  const re = new RegExp(series.pattern, 'u');
  const families = new Map<string, LoadedCard[]>();
  for (const c of pool) {
    // pinned cards and crown- directive cards (own expiry/supersede rules) are never trimmed as a series
    if (c.entry.pinned || c.entry.file.startsWith(CROWN_CARD_PREFIX)) continue;
    const fam = re.exec(c.entry.name)?.[1];
    if (!fam) continue;
    const list = families.get(fam) ?? [];
    list.push(c);
    families.set(fam, list);
  }
  const archived = new Set<LoadedCard>();
  for (const list of families.values()) {
    const newestFirst = [...list].sort((a, b) => b.entry.name.localeCompare(a.entry.name) || b.mtimeMs - a.mtimeMs);
    for (const c of newestFirst.slice(Math.floor(series.keepLatest))) archived.add(c);
  }
  return { kept: pool.filter(c => !archived.has(c)), archived: pool.filter(c => archived.has(c)) };
}

export function planSeatConsolidation(cards: readonly LoadedCard[], nowMs: number, maxCardBytes: number, dedupSimilarityFloor: number): ConsolidationPlan {
  return planSeatConsolidationWithSeries(cards, nowMs, { maxCardBytes, dedupSimilarityFloor });
}

/** planSeatConsolidation ⊕ time-stamped series retention (pack series_name_pattern × policy series_keep_latest). */
export function planSeatConsolidationWithSeries(
  cards: readonly LoadedCard[], nowMs: number,
  opts: { maxCardBytes: number; dedupSimilarityFloor: number; series?: SeriesRetention },
): Required<ConsolidationPlan> {
  const { maxCardBytes, dedupSimilarityFloor, series } = opts;
  const oversized: LoadedCard[] = [];
  const eligible: LoadedCard[] = [];
  for (const c of cards) {
    if (c.bytes > maxCardBytes) oversized.push(c);
    else eligible.push(c);
  }

  // 1. Expired cards
  const expiredArchives: LoadedCard[] = [];
  const nonExpired: LoadedCard[] = [];
  for (const c of eligible) {
    const exp = expiryOfDescription(c.entry.description);
    if (exp !== null && exp <= nowMs) expiredArchives.push(c);
    else nonExpired.push(c);
  }

  // 2. Superseded cards (explicit triage.supersededBy OR `supersedes:` / `대체:` in any non-expired card)
  const replacedByMap = new Map<string, string>();
  for (const c of nonExpired) {
    for (const target of extractSupersededTargets(c.entry)) {
      if (target !== c.entry.name) replacedByMap.set(target, c.entry.file);
    }
  }
  const supersededArchives: LoadedCard[] = [];
  const unsupersededPool: LoadedCard[] = [];
  for (const c of nonExpired) {
    const baseName = c.entry.file.replace(/\.md$/iu, '');
    if (c.entry.triage?.supersededBy || replacedByMap.has(c.entry.name) || replacedByMap.has(baseName)) {
      supersededArchives.push(c);
    } else {
      unsupersededPool.push(c);
    }
  }

  // 2b. Time-stamped series retention (e.g. one mail-digest card per bulk ack → 180 cards flood the core block)
  const { kept: activePool, archived: seriesArchives } = splitSeries(unsupersededPool, series);

  // 3. Duplicate grouping on activePool (deterministic order)
  const sortedPool = [...activePool].sort((a, b) => a.entry.name.localeCompare(b.entry.name));
  const groups: LoadedCard[][] = [];
  for (const card of sortedPool) {
    const match = groups.find(g => g.some(member => isDuplicatePair(member.entry, card.entry, dedupSimilarityFloor)));
    if (match) match.push(card);
    else groups.push([card]);
  }

  const survivors: { entry: SeatMemoryEntry; changed: boolean }[] = [];
  const duplicateArchives: LoadedCard[] = [];
  for (const g of groups) {
    const merged = mergeDuplicateGroup(g);
    survivors.push({ entry: merged.survivor, changed: merged.changed });
    duplicateArchives.push(...merged.dropped);
  }

  return {
    survivors,
    duplicateArchives,
    supersededArchives,
    expiredArchives,
    seriesArchives,
    oversized,
    supersededNames: new Set(supersededArchives.map(c => c.entry.name)),
    expiredNames: new Set(expiredArchives.map(c => c.entry.name)),
    seriesNames: new Set(seriesArchives.map(c => c.entry.name)),
    duplicateNames: new Set(duplicateArchives.map(c => c.entry.name)),
  };
}

/** Rebuild MEMORY.md under core_block_max_lines and core_block_max_bytes:
 *  - Excludes every archived (duplicate / superseded / expired) file.
 *  - Preserves hand-written charter/headed sections (from first `#` heading onward) minus any stale links.
 *  - Orders active lines: pinned first → active crown- cards newest first → remaining active cards newest first. */
export function buildConsolidatedIndexText(opts: {
  existingIndex: string;
  survivors: readonly { entry: SeatMemoryEntry; mtimeMs: number }[];
  removedFiles: ReadonlySet<string>;
  maxLines: number;
  maxBytes: number;
}): { text: string; lines: number; bytes: number; withinCap: boolean } {
  const rawLines = opts.existingIndex ? opts.existingIndex.replace(/\n+$/, '').split('\n') : [];
  const firstHeading = rawLines.findIndex(l => HEADING_RE.test(l));
  const charterRaw = firstHeading >= 0 ? rawLines.slice(firstHeading) : [];
  const charterLines = charterRaw.filter(l => {
    const f = /\]\(([^()\s]+\.md)\)/u.exec(l)?.[1];
    return !f || !opts.removedFiles.has(f);
  });

  const ordered = [...opts.survivors].sort((a, b) =>
    Number(Boolean(b.entry.pinned)) - Number(Boolean(a.entry.pinned))
    || Number(b.entry.file.startsWith(CROWN_CARD_PREFIX)) - Number(a.entry.file.startsWith(CROWN_CARD_PREFIX))
    || b.mtimeMs - a.mtimeMs
    || a.entry.name.localeCompare(b.entry.name),
  );

  const lineBytes = (l: string): number => Buffer.byteLength(l, 'utf8') + 1;
  const keptCharter: string[] = [];
  let usedBytes = 0;
  let usedLines = 0;
  for (const l of charterLines) {
    const b = lineBytes(l);
    if (usedLines + 1 > opts.maxLines || usedBytes + b > opts.maxBytes) break;
    keptCharter.push(l);
    usedLines += 1;
    usedBytes += b;
  }

  // Reserve 1 blank separator line if we have both active lines and charter lines
  const sepBytes = keptCharter.length > 0 ? 1 : 0;
  const sepLines = keptCharter.length > 0 ? 1 : 0;
  const activeLines: string[] = [];
  for (const s of ordered) {
    const line = seatMemoryIndexLine(s.entry);
    const b = lineBytes(line);
    const extraSepB = activeLines.length === 0 ? sepBytes : 0;
    const extraSepL = activeLines.length === 0 ? sepLines : 0;
    if (usedLines + extraSepL + 1 > opts.maxLines || usedBytes + extraSepB + b > opts.maxBytes) continue;
    activeLines.push(line);
    usedLines += extraSepL + 1;
    usedBytes += extraSepB + b;
  }

  const combined = activeLines.length > 0 && keptCharter.length > 0
    ? [...activeLines, '', ...keptCharter]
    : activeLines.length > 0
      ? activeLines
      : keptCharter;
  const text = combined.length > 0 ? `${combined.join('\n')}\n` : '';
  const bytes = text ? Buffer.byteLength(text, 'utf8') : 0;
  const lines = combined.length;
  return { text, lines, bytes, withinCap: lines <= opts.maxLines && bytes <= opts.maxBytes };
}

// ── Canary Recall Quiz ────────────────────────────────────────────────────────────────────────────────────────────────

/** One question per distinct query signature. Digits are dropped from the query, so cards that differ only by a stamp
 *  (a series) ask the SAME question — that question is answered by any card of the group (`acceptCards`), and it counts
 *  once, so a 180-card series neither fails 179 unanswerable quizzes nor outweighs the seat's other cards. */
export function buildAutoCanaryQuestions(survivors: readonly SeatMemoryEntry[]): CanaryQuestion[] {
  const byQuery = new Map<string, string[]>();
  for (const entry of survivors) {
    const tokens = [
      ...entry.name.split(/[-_]+/).filter(t => t.length >= 2 && !/^\d+$/u.test(t)),
      ...extractKeywords(entry.description),
    ];
    const uniq = [...new Set(tokens)].slice(0, 6);
    if (uniq.length <= 1) continue;
    const query = `${uniq.join(' ')} 확인`;
    const group = byQuery.get(query) ?? [];
    group.push(entry.name);
    byQuery.set(query, group);
  }
  const out: CanaryQuestion[] = [];
  for (const [query, names] of byQuery) {
    const expectedCard = names[0]!;
    out.push({ id: `canary:${expectedCard}`, query, expectedCard, ...(names.length > 1 ? { acceptCards: names } : {}) });
  }
  return out;
}

export function runCanaryQuiz(opts: {
  seat: string;
  dir: string;
  questions: readonly CanaryQuestion[];
  forbiddenNames: ReadonlySet<string>;
  policy: MemoryStewardPolicy;
  nowMs: number;
  sessionNonce: string;
}): CanarySeatResult {
  const idx = buildSeatMemoryIndexBlock(opts.seat, opts.dir, {
    maxLines: opts.policy.coreBlockMaxLines,
    maxBytes: opts.policy.coreBlockMaxBytes,
    nowMs: opts.nowMs,
  });
  const indexText = idx?.block ?? '';
  const indexLines = idx?.lines ?? 0;
  const indexBytes = idx?.bytes ?? 0;
  const coreBlockWithinCap = indexLines <= opts.policy.coreBlockMaxLines && indexBytes <= opts.policy.coreBlockMaxBytes;

  let staleExposed = 0;
  const staleSeen = new Set<string>();
  for (const name of opts.forbiddenNames) {
    if (indexText.includes(`[${name}]`) || indexText.includes(`(${name}.md)`)) {
      staleSeen.add(name);
    }
  }

  let hits = 0;
  const missed: string[] = [];
  for (let i = 0; i < opts.questions.length; i += 1) {
    const q = opts.questions[i]!;
    const recalled = recallSeatMemoriesForTurn({
      seat: opts.seat,
      dir: opts.dir,
      text: q.query,
      sessionKey: `steward-canary:${opts.seat}:${opts.sessionNonce}:${i}`,
      now: opts.nowMs,
    });
    const names = recalled?.names ?? [];
    for (const n of names) {
      if (opts.forbiddenNames.has(n)) staleSeen.add(n);
    }
    if (names.includes(q.expectedCard) || (q.acceptCards ?? []).some(n => names.includes(n))) hits += 1;
    else missed.push(q.expectedCard);
  }
  staleExposed = staleSeen.size;
  const total = opts.questions.length;
  const hitRate = total === 0 ? 1 : Number((hits / total).toFixed(4));
  return {
    seat: opts.seat,
    total,
    hits,
    hitRate,
    staleExposed,
    coreBlockWithinCap,
    indexLines,
    indexBytes,
    missed,
  };
}

// ── End-to-end Seat Consolidation (Lock · Read · Plan · Atomic Commit/Rollback · Canary) ──────────────────────────────

export function consolidateSeatMemory(opts: {
  seat: string;
  dir: string;
  pack: MemoryStewardPack;
  policy: MemoryStewardPolicy;
  now: Date;
  questions?: readonly CanaryQuestion[];
  fs?: StewardFsOps;
  /** Fault injection hook: called right after entering writing stage, before commit finishes. */
  beforeCommit?: (stage: 'card' | 'archive' | 'index', file: string) => void;
}): SeatConsolidationResult {
  const fs = opts.fs ?? defaultStewardFs();
  const emptyCanary: CanarySeatResult = {
    seat: opts.seat, total: 0, hits: 0, hitRate: 1, staleExposed: 0, coreBlockWithinCap: true, indexLines: 0, indexBytes: 0, missed: [],
  };

  if (!fs.exists(opts.dir)) {
    return {
      seat: opts.seat, ok: true, skipped: 'empty', rolledBack: false, recoveredCrash: false,
      scanned: 0, deduplicated: 0, supersededArchived: 0, expiredArchived: 0, seriesArchived: 0, activeSurviving: 0,
      oversizedSkipped: 0, staleRemaining: 0, coreBlockWithinCap: true, canary: emptyCanary, errors: [],
    };
  }

  const lock = acquireSeatLock(opts.dir, opts.pack.lockFile, opts.now, opts.policy.lockStaleSec);
  if (!lock.acquired || !lock.token) {
    const errMsg = lock.error ?? `lock held by pid ${lock.holder?.pid ?? 'unknown'} since ${lock.holder?.acquiredAt ?? 'unknown'}`;
    return {
      seat: opts.seat, ok: false, skipped: 'lock-held', rolledBack: false, recoveredCrash: false,
      scanned: 0, deduplicated: 0, supersededArchived: 0, expiredArchived: 0, seriesArchived: 0, activeSurviving: 0,
      oversizedSkipped: 0, staleRemaining: 0, coreBlockWithinCap: true, canary: emptyCanary,
      errors: [{ stage: 'lock', file: opts.pack.lockFile, message: errMsg }],
    };
  }

  const token = lock.token;
  try {
    // Clean up any orphan temp files left by a prior mid-write crash
    const orphansCleaned = cleanupOrphanTemps(opts.dir, fs);
    const recoveredCrash = lock.recoveredCrash || orphansCleaned > 0;

    // 1. Read every card file; ANY read failure aborts fail-closed leaving existing files untouched.
    const errors: SeatConsolidationError[] = [];
    const loaded: LoadedCard[] = [];
    const files = fs.readdir(opts.dir).sort();
    for (const file of files) {
      if (file === SEAT_MEMORY_INDEX_FILE || file.startsWith('.') || !file.endsWith('.md')) continue;
      const full = join(opts.dir, file);
      if (!fs.isRegularFile(full)) continue;
      let rawText: string;
      try {
        rawText = fs.readFile(full);
      } catch (e) {
        errors.push({ stage: 'read', file, message: e instanceof Error ? e.message : String(e) });
        continue;
      }
      const parsed = parseSeatMemoryText(rawText, file);
      if (!parsed) continue;
      loaded.push({ entry: parsed, rawText, mtimeMs: fs.statMtimeMs(full), bytes: Buffer.byteLength(rawText, 'utf8') });
    }

    if (errors.length > 0) {
      return {
        seat: opts.seat, ok: false, rolledBack: false, recoveredCrash,
        scanned: loaded.length + errors.length, deduplicated: 0, supersededArchived: 0, expiredArchived: 0, seriesArchived: 0,
        activeSurviving: loaded.length, oversizedSkipped: 0, staleRemaining: 0, coreBlockWithinCap: true,
        canary: emptyCanary, errors,
      };
    }

    if (loaded.length === 0) {
      return {
        seat: opts.seat, ok: true, skipped: 'empty', rolledBack: false, recoveredCrash,
        scanned: 0, deduplicated: 0, supersededArchived: 0, expiredArchived: 0, seriesArchived: 0, activeSurviving: 0,
        oversizedSkipped: 0, staleRemaining: 0, coreBlockWithinCap: true, canary: emptyCanary, errors: [],
      };
    }

    // 2. Plan consolidation purely
    const nowMs = opts.now.getTime();
    const plan = planSeatConsolidationWithSeries(loaded, nowMs, {
      maxCardBytes: opts.policy.maxCardBytes, dedupSimilarityFloor: opts.policy.dedupSimilarityFloor, series: seriesRetentionOf(opts.pack, opts.policy),
    });
    const mtimeByFile = new Map(loaded.map(c => [c.entry.file, c.mtimeMs]));
    const toArchive: Array<{ card: LoadedCard; bucket: 'duplicate' | 'superseded' | 'expired' | 'series' }> = [
      ...plan.duplicateArchives.map(card => ({ card, bucket: 'duplicate' as const })),
      ...plan.supersededArchives.map(card => ({ card, bucket: 'superseded' as const })),
      ...plan.expiredArchives.map(card => ({ card, bucket: 'expired' as const })),
      ...plan.seriesArchives.map(card => ({ card, bucket: 'series' as const })),
    ];
    const removedFiles = new Set(toArchive.map(x => x.card.entry.file));
    const indexPath = join(opts.dir, SEAT_MEMORY_INDEX_FILE);
    const existingIndex = fs.exists(indexPath) ? readSeatMemoryIndex(opts.dir) : '';
    const allSurvivorsForIndex = [
      ...plan.survivors.map(s => ({ entry: s.entry, mtimeMs: mtimeByFile.get(s.entry.file) ?? nowMs })),
      ...plan.oversized.map(o => ({ entry: o.entry, mtimeMs: o.mtimeMs })),
    ];
    const nextIndex = buildConsolidatedIndexText({
      existingIndex,
      survivors: allSurvivorsForIndex,
      removedFiles,
      maxLines: opts.policy.coreBlockMaxLines,
      maxBytes: opts.policy.coreBlockMaxBytes,
    });

    // 3. Snapshot original live bytes for atomic rollback on ANY write error
    const snapshots = new Map<string, string | null>();
    const archivedPaths: string[] = [];
    const createdTemps: string[] = [];
    const snapshotOnce = (path: string): void => {
      if (snapshots.has(path)) return;
      snapshots.set(path, fs.exists(path) ? fs.readFile(path) : null);
    };

    const stamp = opts.now.toISOString().replace(/[:.]/g, '-');
    const archiveBase = join(opts.dir, opts.pack.archiveDir, stamp);

    try {
      updateLockStage(opts.dir, opts.pack.lockFile, token, opts.now, 'writing');

      // 3a. Write merged survivor cards via temp + atomic rename
      for (const s of plan.survivors) {
        if (!s.changed) continue;
        const target = join(opts.dir, s.entry.file);
        snapshotOnce(target);
        opts.beforeCommit?.('card', s.entry.file);
        const tmp = join(opts.dir, `${TMP_PREFIX}${token}.${s.entry.file}`);
        createdTemps.push(tmp);
        fs.writeFile(tmp, renderCard(s.entry));
        fs.renameFile(tmp, target);
      }

      // 3b. Archive duplicates, superseded, and expired cards out of active dir
      if (toArchive.length > 0) {
        fs.mkdir(archiveBase);
        for (const item of toArchive) {
          const src = join(opts.dir, item.card.entry.file);
          snapshotOnce(src);
          opts.beforeCommit?.('archive', item.card.entry.file);
          const dst = join(archiveBase, `${item.bucket}-${basename(item.card.entry.file)}`);
          fs.writeFile(dst, item.card.rawText);
          archivedPaths.push(dst);
          fs.unlinkFile(src);
        }
      }

      // 3c. Rewrite MEMORY.md core block atomically under caps
      if (nextIndex.text !== existingIndex || !fs.exists(indexPath)) {
        snapshotOnce(indexPath);
        opts.beforeCommit?.('index', SEAT_MEMORY_INDEX_FILE);
        const tmp = join(opts.dir, `${TMP_PREFIX}${token}.${SEAT_MEMORY_INDEX_FILE}`);
        createdTemps.push(tmp);
        fs.writeFile(tmp, nextIndex.text);
        fs.renameFile(tmp, indexPath);
      }
    } catch (e) {
      // Roll back every touched live file and clean temps/archives so existing cards remain 100% intact
      for (const tmp of createdTemps) {
        try { if (fs.exists(tmp)) fs.unlinkFile(tmp); } catch { /* best-effort */ }
      }
      for (const [path, orig] of snapshots.entries()) {
        try {
          if (orig === null) { if (fs.exists(path)) fs.unlinkFile(path); }
          else fs.writeFile(path, orig);
        } catch { /* best-effort rollback */ }
      }
      for (const ap of archivedPaths) {
        try { if (fs.exists(ap)) fs.unlinkFile(ap); } catch { /* best-effort */ }
      }
      return {
        seat: opts.seat, ok: false, rolledBack: true, recoveredCrash,
        scanned: loaded.length, deduplicated: 0, supersededArchived: 0, expiredArchived: 0, seriesArchived: 0,
        activeSurviving: loaded.length, oversizedSkipped: plan.oversized.length,
        staleRemaining: plan.expiredArchives.length + plan.supersededArchives.length + plan.duplicateArchives.length + plan.seriesArchives.length,
        coreBlockWithinCap: nextIndex.withinCap,
        canary: emptyCanary,
        errors: [{ stage: 'write', message: e instanceof Error ? e.message : String(e) }],
      };
    }

    // 4. Verify post-consolidation canary recall + zero stale exposure + core block cap
    const forbidden = new Set<string>([
      ...plan.supersededNames,
      ...plan.expiredNames,
      ...plan.duplicateNames,
      ...plan.seriesNames,
    ]);
    const questions = opts.questions ?? buildAutoCanaryQuestions(plan.survivors.map(s => s.entry));
    const canary = runCanaryQuiz({
      seat: opts.seat,
      dir: opts.dir,
      questions,
      forbiddenNames: forbidden,
      policy: opts.policy,
      nowMs,
      sessionNonce: `${nowMs}-${token}`,
    });

    // Re-check active files on disk for any lingering expired/superseded entries
    const staleRemaining = canary.staleExposed;
    const capOk = nextIndex.withinCap && canary.coreBlockWithinCap;

    return {
      seat: opts.seat,
      ok: true,
      rolledBack: false,
      recoveredCrash,
      scanned: loaded.length,
      deduplicated: plan.duplicateArchives.length,
      supersededArchived: plan.supersededArchives.length,
      expiredArchived: plan.expiredArchives.length,
      seriesArchived: plan.seriesArchives.length,
      activeSurviving: plan.survivors.length + plan.oversized.length,
      oversizedSkipped: plan.oversized.length,
      staleRemaining,
      coreBlockWithinCap: capOk,
      canary,
      errors: [],
    };
  } finally {
    releaseSeatLock(opts.dir, opts.pack.lockFile, token);
  }
}

export function computeStewardKpi(results: readonly SeatConsolidationResult[]): MemoryStewardKpi {
  if (results.length === 0) {
    return { canary_recall_hit_rate: 1, stale_cards: 0, core_block_within_cap: 1, seats_checked: 0, seats_failed: 0 };
  }
  const okResults = results.filter(r => r.ok);
  const totalQ = okResults.reduce((s, r) => s + r.canary.total, 0);
  const totalHits = okResults.reduce((s, r) => s + r.canary.hits, 0);
  const hitRate = totalQ === 0 ? (okResults.length > 0 ? 1 : 0) : Number((totalHits / totalQ).toFixed(4));
  const stale = results.reduce((s, r) => s + r.staleRemaining, 0);
  const capOk = results.every(r => r.coreBlockWithinCap) ? 1 : 0;
  const failed = results.filter(r => !r.ok).length;
  return {
    canary_recall_hit_rate: hitRate,
    stale_cards: stale,
    core_block_within_cap: capOk,
    seats_checked: results.length,
    seats_failed: failed,
  };
}

export function foldSeatResultIntoState(state: MemoryStewardState, result: SeatConsolidationResult, now: Date): void {
  const at = now.toISOString();
  state.lastRunAt = at;
  state.seats[result.seat] = {
    ok: result.ok,
    at,
    deduplicated: result.deduplicated,
    supersededArchived: result.supersededArchived,
    expiredArchived: result.expiredArchived,
    seriesArchived: result.seriesArchived,
    activeSurviving: result.activeSurviving,
    staleRemaining: result.staleRemaining,
    canaryHitRate: result.canary.hitRate,
    coreBlockWithinCap: result.coreBlockWithinCap,
    recoveredCrash: result.recoveredCrash,
    errors: result.errors,
  };
  for (const err of result.errors) {
    state.failures.push({ at, seat: result.seat, stage: err.stage, message: err.message });
  }
  const entries = Object.values(state.seats);
  const okEntries = entries.filter(e => e.ok);
  const avgHitRate = okEntries.length === 0
    ? 0
    : Number((okEntries.reduce((s, e) => s + e.canaryHitRate, 0) / okEntries.length).toFixed(4));
  state.kpi = {
    canary_recall_hit_rate: avgHitRate,
    stale_cards: entries.reduce((s, e) => s + e.staleRemaining, 0),
    core_block_within_cap: entries.every(e => e.coreBlockWithinCap) ? 1 : 0,
    seats_checked: entries.length,
    seats_failed: entries.filter(e => !e.ok).length,
  };
}

/** Quick read-only hygiene inspection used by `observe()` before planning consolidation. */
export function inspectSeatHygiene(seat: string, dir: string, nowMs: number, policy: MemoryStewardPolicy): ReturnType<typeof inspectSeatHygieneWithSeries> {
  return inspectSeatHygieneWithSeries(seat, dir, nowMs, policy);
}

/** inspectSeatHygiene ⊕ series retention — `series` is folded into the policy argument's companion object. */
export function inspectSeatHygieneWithSeries(seat: string, dir: string, nowMs: number, policy: MemoryStewardPolicy & { series?: SeriesRetention }): {
  seat: string;
  scanned: number;
  duplicates: number;
  superseded: number;
  expired: number;
  staleTotal: number;
  indexOverCap: boolean;
  needsConsolidation: boolean;
} {
  if (!existsSync(dir)) {
    return { seat, scanned: 0, duplicates: 0, superseded: 0, expired: 0, staleTotal: 0, indexOverCap: false, needsConsolidation: false };
  }
  const fs = defaultStewardFs();
  const loaded: LoadedCard[] = [];
  for (const file of fs.readdir(dir).sort()) {
    if (file === SEAT_MEMORY_INDEX_FILE || file.startsWith('.') || !file.endsWith('.md')) continue;
    const full = join(dir, file);
    if (!fs.isRegularFile(full)) continue;
    try {
      const rawText = fs.readFile(full);
      const parsed = parseSeatMemoryText(rawText, file);
      if (parsed) loaded.push({ entry: parsed, rawText, mtimeMs: fs.statMtimeMs(full), bytes: Buffer.byteLength(rawText, 'utf8') });
    } catch { /* observe will surface full read errors during consolidate */ }
  }
  const plan = planSeatConsolidationWithSeries(loaded, nowMs, { maxCardBytes: policy.maxCardBytes, dedupSimilarityFloor: policy.dedupSimilarityFloor, ...(policy.series ? { series: policy.series } : {}) });
  const rawIdx = readSeatMemoryIndex(dir);
  const idxLines = rawIdx ? rawIdx.replace(/\n+$/, '').split('\n').length : 0;
  const idxBytes = rawIdx ? Buffer.byteLength(rawIdx, 'utf8') : 0;
  const indexOverCap = idxLines > policy.coreBlockMaxLines || idxBytes > policy.coreBlockMaxBytes;
  const staleTotal = plan.duplicateArchives.length + plan.supersededArchives.length + plan.expiredArchives.length + plan.seriesArchives.length;
  return {
    seat,
    scanned: loaded.length,
    duplicates: plan.duplicateArchives.length,
    superseded: plan.supersededArchives.length,
    expired: plan.expiredArchives.length,
    staleTotal,
    indexOverCap,
    needsConsolidation: staleTotal > 0 || indexOverCap || loaded.length > 0,
  };
}
