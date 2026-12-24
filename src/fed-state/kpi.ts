import { officeKpi, officeKpiLines } from './office-kpi.js';
import { capsuleKpi, capsuleKpiLines } from './capsule-kpi.js';
import { watchHealKpi } from '../kit/director-catch/heal.js';
import { notifyNoise } from '../domains/ceo-notify-floor.js';
// fed-state reader — federation KPIs (one definition for pulse · board · CLI).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fedGitDir, mainCommits } from './main-landings.js';
export { fedGitDir };
import { aggregateLandAttribution, buildAttributedLandFact, type LandAttributionSummary } from '../kit/land-attribution/index.js';
import type { StageRow } from '../kit/stage-ledger/index.js';
import { loadRailPolicy } from '../kit/stage-ledger/rail.js';
import { FACT_WINDOW_CARRY_MS, type Fact, readFacts, readHandFactsBefore } from './ledger.js';
import { simulationKpi } from './simulation-kpi.js';
import { defaultSeatStateRoot } from '../knowledge/docs-roots.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';

export interface FedKpi {
  office?: ReturnType<typeof officeKpi>;
  capsule?: ReturnType<typeof capsuleKpi>;
  watchHeal?: ReturnType<typeof watchHealKpi>;
  notify_noise?: ReturnType<typeof notifyNoise>;
  simulation?: ReturnType<typeof simulationKpi>;
  windowStart: string; windowEnd: string; hours: number;
  idleWithWorkHands: number; idleWithWorkSeats: string[];
  landedPerHour: number; landed: number;
  /** HAND-RAISE-ZERO-BY-DESIGN — hand-raises in window and ratio per landed PR (`null` when handRaises > 0 and landed = 0). */
  handRaises: number;
  handsPerLand: number | null;
  /** LAND-AUTHOR-ATTRIBUTION — landed PR counts by author bucket (hand · tc · harness-ta · claude-op · bot · unidentified). */
  landedByAuthor?: LandAttributionSummary;
  opInboundPerHour: number; opInbound: number;
  opTurnsByMailPct: number | null; opTurns: number; opTurnsByMail: number;
  aux: { workNext: number; claims: number; stewardWakes: number; reclaims: number; blocks: number; greens: number };
  /** FED-FACT-OP-ACTIONS — the OP seat's 성과 (state-changing actions it decided · graphs/policies/fed-rubric.yaml). Absent = policy unreadable. */
  opAchievement?: import('./actions.js').SeatAchievement;
  /** OP-PURPOSE-ANCHOR-CONVENE — the readjust contract (kpi_drop_actioned_ratio · misses) from the kit/op-purpose ledger. Absent = unreadable. */
  opReadjust?: import('../kit/op-purpose/index.js').ReadjustKpi;
  railLostWork?: RailLostWorkKpi;
}

export interface RailWorkKey {
  railId: string;
  host: string;
  service: string;
  workId: string;
}

export interface RailWorkAtPark extends RailWorkKey {
  startedVersion: string;
  epoch: number;
  checkpointRef: string | null;
}

type RailResolution = 'terminal' | 'resume' | 'requeue';
const railResolutionKinds = ['terminal', 'requeue'] as const;
type FinalRailResolution = typeof railResolutionKinds[number];
export interface RailWorkResolution extends RailWorkAtPark {
  receiptId: string;
  kind: RailResolution;
}

type RailWorkScope = Pick<RailWorkKey, 'railId' | 'host' | 'service'>;

export interface RailLostWorkKpi {
  /** Definitive total, available only when the expected scopes are fully measured. */
  lostWork: number | null;
  observedLostWork: number;
  expectedScopes: readonly RailWorkScope[];
  unmeasuredScopes: readonly RailWorkScope[];
  coverage: 'complete' | 'partial' | 'unmeasured';
  observedUniqueWork: number;
  resolvedBy: Record<FinalRailResolution, number>;
  resolutions: readonly RailWorkResolution[];
  unresolved: readonly RailWorkAtPark[];
  duplicateReceipts: number;
}

/** Project eligible park evidence at evaluation. Scope coverage must come from the
 * ledger reader, which knows whether the remote log was actually collected. */
export function computeRailLostWork(
  expectedScopes: readonly RailWorkScope[],
  measuredScopes: readonly RailWorkScope[],
  snapshots: readonly RailWorkAtPark[],
  receipts: readonly RailWorkResolution[],
  confirmedAbsent: readonly RailWorkAtPark[] = [],
): RailLostWorkKpi {
  const scopeKey = ({ railId, host, service }: RailWorkScope) => JSON.stringify([railId, host, service]);
  const workKey = (work: RailWorkKey) => JSON.stringify([scopeKey(work), work.workId]);
  const expected = new Map(expectedScopes.map(scope => [scopeKey(scope), scope]));
  const measured = new Set(measuredScopes.map(scopeKey).filter(key => expected.has(key)));
  const unmeasuredScopes = [...expected].filter(([key]) => !measured.has(key)).map(([, scope]) => scope);
  const coverage = measured.size === 0 ? 'unmeasured' : unmeasuredScopes.length ? 'partial' : 'complete';
  const work = new Map<string, RailWorkAtPark>();
  for (const snapshot of snapshots) {
    if (!expected.has(scopeKey(snapshot))) continue;
    const key = workKey(snapshot);
    const previous = work.get(key);
    if (!previous || snapshot.epoch > previous.epoch) work.set(key, snapshot);
  }
  const seen = new Set<string>();
  const resolutions = new Map<string, RailWorkResolution>();
  const resolutionKinds = loadRailResolutionKinds();
  const samePosition = (a: RailWorkAtPark, b: RailWorkAtPark) =>
    a.epoch === b.epoch && a.startedVersion === b.startedVersion && a.checkpointRef === b.checkpointRef;
  let duplicateReceipts = 0;
  for (const receipt of receipts) {
    const key = workKey(receipt);
    const snapshot = work.get(key);
    if (!snapshot || !receipt.receiptId || !measured.has(scopeKey(receipt)) || !samePosition(receipt, snapshot)) continue;
    const receiptKey = JSON.stringify([scopeKey(receipt), receipt.receiptId]);
    if (seen.has(receiptKey)) {
      duplicateReceipts++;
      continue;
    }
    seen.add(receiptKey);
    if (receipt.kind !== 'resume' && resolutionKinds?.includes(receipt.kind) && !resolutions.has(key)) resolutions.set(key, receipt);
  }
  const resolvedBy = { terminal: 0, requeue: 0 };
  for (const receipt of resolutions.values()) {
    if (receipt.kind !== 'resume') resolvedBy[receipt.kind]++;
  }
  // Complete log collection is coverage. A work item needs its own absence observation.
  const lostByKey = new Map<string, RailWorkAtPark>();
  for (const observation of confirmedAbsent) {
    const key = workKey(observation);
    const snapshot = work.get(key);
    if (snapshot && measured.has(scopeKey(snapshot)) && samePosition(snapshot, observation) && !resolutions.has(key)) {
      lostByKey.set(key, snapshot);
    }
  }
  const unresolved = [...work].filter(([key]) => !resolutions.has(key) && !lostByKey.has(key)).map(([, snapshot]) => snapshot);
  return {
    lostWork: coverage === 'complete' && resolutionKinds && !unresolved.length ? lostByKey.size : null,
    observedLostWork: lostByKey.size,
    expectedScopes: [...expected.values()],
    unmeasuredScopes,
    coverage,
    observedUniqueWork: work.size,
    resolvedBy,
    resolutions: [...resolutions.values()],
    unresolved,
    duplicateReceipts,
  };
}

/** The rail ledger as the KPI reader sees it: one host's own `stage-ledger/rail.jsonl` rows. Only that host's
 * scopes count as measured — a remote scope named in this log was not collected here. */
export interface RailLedgerSource {
  readonly host: string;
  rows(): readonly StageRow[];
  /** The rail target hosts from an independent source (world resource facts · `worldRailTargets`), not from the rows.
   * A host named here with no scope row is unmeasured. Null = the source is unreadable → the total stays UNMEASURED. */
  expectedHosts(): readonly string[] | null;
}

export interface RailParkEvidence {
  expectedScopes: RailWorkScope[];
  measuredScopes: RailWorkScope[];
  snapshots: RailWorkAtPark[];
  receipts: RailWorkResolution[];
  confirmedAbsent: RailWorkAtPark[];
}

const RAIL_PARK_CONTRACT = 'rail-park@1';
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** Fold rail-park@1 event rows (record = scope · park · receipt · absent) into the computeRailLostWork inputs.
 * No rail-park record at all = every expected host unmeasured (UNMEASURED, never a dropped line).
 * Malformed rows leave their scope unmeasured; an unscoped contract row leaves the whole total unmeasured.
 * `expectedHosts` comes from outside the rows: a rail host with no collected scope row adds an unmeasured
 * wildcard scope (its log and rows may be missing together), and null (unreadable) adds one for unknown hosts. */
export function collectRailParkEvidence(rows: readonly StageRow[], host: string,
  expectedHosts: readonly string[] | null): RailParkEvidence {
  const scopes = new Map<string, RailWorkScope>();
  // A scope with a related row this reader could not parse is not measured (never a confident 0 over missing work).
  const malformed = new Set<string>();
  const out: RailParkEvidence = { expectedScopes: [], measuredScopes: [], snapshots: [], receipts: [], confirmedAbsent: [] };
  let unscoped = false;
  for (const row of rows) {
    const m = row.phase === 'event' ? row.meta : undefined;
    if (!m || m.contract !== RAIL_PARK_CONTRACT) continue;
    const railId = str(m.railId), rowHost = str(m.host), service = str(m.service);
    // A contract row whose scope cannot be identified may hide parked work anywhere — the total stays unmeasured.
    if (!railId || !rowHost || !service) { unscoped = true; continue; }
    const scope = { railId, host: rowHost, service };
    const scopeId = JSON.stringify([railId, rowHost, service]);
    scopes.set(scopeId, scope);
    if (m.record === 'scope') continue;
    const workId = str(m.workId), startedVersion = str(m.startedVersion), epoch = m.epoch;
    if (!workId || !startedVersion || typeof epoch !== 'number' || !Number.isSafeInteger(epoch)
      || !['park', 'absent', 'receipt'].includes(String(m.record))) { malformed.add(scopeId); continue; }
    const work: RailWorkAtPark = { ...scope, workId, startedVersion, epoch, checkpointRef: str(m.checkpointRef) };
    if (m.record === 'park') out.snapshots.push(work);
    else if (m.record === 'absent') out.confirmedAbsent.push(work);
    else if (m.record === 'receipt') {
      const receiptId = str(m.receiptId), kind = m.kind;
      if (receiptId && (kind === 'terminal' || kind === 'resume' || kind === 'requeue')) out.receipts.push({ ...work, receiptId, kind });
      else malformed.add(scopeId);
    }
  }
  // No rail-park row at all cannot tell «ledger not collected» from «nothing parked» — every expected host stays unmeasured.
  const collectedHosts = new Set([...scopes.values()].map(scope => scope.host));
  const missingHosts = expectedHosts === null ? ['*'] : expectedHosts.filter(h => !collectedHosts.has(h));
  if (unscoped) missingHosts.push('*');
  for (const h of new Set(missingHosts)) scopes.set(JSON.stringify(['*', h, '*']), { railId: '*', host: h, service: '*' });
  out.expectedScopes = [...scopes.values()];
  // A wildcard scope stands for rows that were never collected — never measured, even for this host.
  out.measuredScopes = out.expectedScopes.filter(scope => scope.host === host && scope.railId !== '*'
    && !malformed.has(JSON.stringify([scope.railId, scope.host, scope.service])));
  return out;
}

/** RAIL-LOST-WORK-KPI — the rail ledger → the lost-work KPI (the caller fails open on a throw · no line). */
export function railLostWorkFromLedger(source: RailLedgerSource): RailLostWorkKpi {
  const e = collectRailParkEvidence(source.rows(), source.host, source.expectedHosts());
  return computeRailLostWork(e.expectedScopes, e.measuredScopes, e.snapshots, e.receipts, e.confirmedAbsent);
}

function liveRailLedger(): RailLedgerSource {
  const live = require('../kit/stage-ledger/rail-live.js') as typeof import('../kit/stage-ledger/rail-live.js');
  const rail = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const stateRoot = live.liveStateRoot();
  const host = live.liveHost();
  const expectedHosts = (): readonly string[] | null => {
    try {
      const { resourceFacts } = require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js');
      const { worldRailTargets } = require('../kit/stage-ledger/rail-world-install.js') as typeof import('../kit/stage-ledger/rail-world-install.js');
      return worldRailTargets(resourceFacts(), host);
    } catch { return null; }
  };
  return { host, rows: () => rail.readRailRows(stateRoot), expectedHosts };
}

function loadRailResolutionKinds(): readonly FinalRailResolution[] | null {
  const section = loadRailPolicy().policy?.doc.lost_work;
  if (!section || typeof section !== 'object' || !('resolution_kinds' in section)) return null;
  const kinds = section.resolution_kinds;
  if (!Array.isArray(kinds) || !kinds.length || !kinds.every(kind => railResolutionKinds.some(known => known === kind))) return null;
  return kinds as FinalRailResolution[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Count hand-raise events in a fact slice (audit ledger facts: decision raise/escalate, hand-kind mail or block). */
export function countHandRaiseFacts(facts: readonly Fact[]): number {
  return facts.filter((f) =>
    (f.type === 'decision' && (f.state === 'raise' || f.state === 'escalate'))
    || (f.type === 'mail' && f.state === 'post' && f.kind === 'hand')
    || (f.type === 'work' && (f.state === 'block' || f.state === 'blocked') && f.kind === 'hand'),
  ).length;
}

/** Compute hands_per_land ratio (fail-closed `null` when handRaises > 0 and landed === 0). */
export function computeHandsPerLand(handRaises: number, landed: number): number | null {
  if (landed <= 0) return handRaises === 0 ? 0 : null;
  return round3(handRaises / landed);
}

/** Pure KPI over a fact list (window = [start, end)). */
export function computeFedKpi(facts: readonly Fact[], start: Date, end: Date, opSeat = 'OP', hasWork?: (seat: string) => boolean, isHand?: (seat: string) => boolean, canon?: (seat: string) => string): FedKpi {
  const hours = Math.max((end.getTime() - start.getTime()) / 3_600_000, 1e-9);
  const inWin = facts.filter(f => { const t = Date.parse(f.ts); return t >= start.getTime() && t < end.getTime(); });
  const idleWithWorkSeats = idleWithWorkHands(facts, end.getTime(), hasWork, isHand, canon).map(h => h.seat);
  // one PR = one land even when coach-land and pr land both record it (dedupe by ref).
  const landFacts = inWin.filter(f => f.type === 'land');
  const landed = new Set(landFacts.filter(f => f.ref).map(f => f.ref)).size + landFacts.filter(f => !f.ref).length;
  const handRaises = countHandRaiseFacts(inWin);
  const handsPerLand = computeHandsPerLand(handRaises, landed);
  const landedByAuthor = landFacts.length > 0 ? aggregateLandAttribution(landFacts) : undefined;
  const opInbound = inWin.filter(f => f.type === 'mail' && f.state === 'post' && f.to === opSeat).length;
  const opTurnFacts = inWin.filter(f => f.type === 'turn' && f.seat === opSeat);
  const opTurnsByMail = opTurnFacts.filter(f => f.state === 'mail').length;
  const n = (p: (f: Fact) => boolean) => inWin.filter(p).length;
  return {
    capsule: capsuleKpi(inWin),
    windowStart: start.toISOString(), windowEnd: end.toISOString(), hours: round1(hours),
    office: officeKpi(facts, start, end),
    idleWithWorkHands: idleWithWorkSeats.length, idleWithWorkSeats,
    landed, landedPerHour: round1(landed / hours),
    handRaises, handsPerLand,
    ...(landedByAuthor ? { landedByAuthor } : {}),
    opInbound, opInboundPerHour: round1(opInbound / hours),
    opTurns: opTurnFacts.length, opTurnsByMail,
    opTurnsByMailPct: opTurnFacts.length === 0 ? null : Math.round((opTurnsByMail / opTurnFacts.length) * 100),
    aux: {
      workNext: n(f => f.type === 'work' && (f.state === 'claimed' || f.state === 'empty')),
      claims: n(f => (f.type === 'work' && f.state === 'claimed') || (f.type === 'cell' && f.state === 'claim')),
      stewardWakes: n(f => f.type === 'steward' && f.state === 'wake'),
      reclaims: n(f => f.type === 'steward' && f.state === 'reclaim'),
      blocks: n(f => (f.type === 'work' && (f.state === 'block' || f.state === 'blocked')) || (f.type === 'cell' && f.state === 'block')),
      greens: n(f => f.type === 'green' || (f.type === 'cell' && f.state === 'green')),
    },
  };
}

/**
 * idle-with-work — ONE definition (fed kpi · fed snapshot · the idle-with-work wake trigger): a hand's LATEST hand fact up
 * to `endMs` (state carries across any window edge) says idle, and it has work unless it said so (workReady:false, or
 * `eln work next` returned empty after it went idle). `sinceMs` = when that idle fact was written (the idle episode).
 * WORK-NEXT-CURRENT-BOARD-FIRST — `hasWork` = «would `eln work next` find work for this hand now?» (the live callers pass
 * kit/work-pull/board-walk-live liveSeatHasWork: the same board walk, no write) — 11-29 09:4x the KPI counted hands «idle with work»
 * while their `work next` said «일감 0». Absent = the facts alone (pure callers · tests).
 */
export function idleWithWorkHands(facts: readonly Fact[], endMs: number, hasWork?: (seat: string) => boolean, isHand?: (seat: string) => boolean, canon?: (seat: string) => string): Array<{ seat: string; sinceMs: number }> {
  // BLOCK-CHURN-AT-DOOR ⑤ — one hand = one row under its CURRENT name (registry aliases: 11-29 19:5x the KPI listed HAND-01
  // and the closed TC-H-CX-1 alias of the same hand side by side). Rows under an old name count only for a hand that wrote
  // nothing under its current name (the tab still runs under the old name) — once the current name writes, the old rows
  // are a tab that is gone.
  const nameOf = (seat: string): string => { if (!canon) return seat; try { return canon(seat); } catch { return seat; } };
  const lastHand = new Map<string, Fact>();
  const lastAlias = new Map<string, Fact>();
  // HAND-TAB-ONE-CONTRACT ⓐ — only contract hands count (kit/seat-area/contract.ts liveIsContractHand: not a coordinator, not
  // a judge) — 11-29 the KPI named MK · JUD-3 · JUD-B · REVIEW-1 «idle with work» while their `work next` was empty.
  const counts = (seat: string): boolean => { if (!isHand) return true; try { return isHand(seat); } catch { return true; } };
  for (const f of facts) {
    if (f.type !== 'hand' || !f.seat || Date.parse(f.ts) >= endMs) continue;
    const seat = nameOf(f.seat);
    if (!counts(seat)) continue;
    const into = seat === f.seat ? lastHand : lastAlias;
    const prev = into.get(seat);
    if (!prev || Date.parse(prev.ts) <= Date.parse(f.ts)) into.set(seat, { ...f, seat });
  }
  for (const [seat, f] of lastAlias) if (!lastHand.has(seat)) lastHand.set(seat, f);
  const emptyAfter = (seat: string, t: number) => facts.some(f => f.type === 'work' && f.state === 'empty' && !!f.seat && nameOf(f.seat) === seat && Date.parse(f.ts) >= t && Date.parse(f.ts) < endMs);
  const askWork = (seat: string): boolean => { if (!hasWork) return true; try { return hasWork(seat); } catch { return true; } };
  // IDLE-WITH-WORK-CLAIM-FOR — an idle pane whose background capsule still runs waits on its own work (11-30: HAND-01 · HAND-12).
  return [...lastHand.values()].filter(f => f.state === 'idle' && f.workReady !== false && !(typeof f.background === 'number' && f.background > 0)
    && !emptyAfter(f.seat!, Date.parse(f.ts)) && askWork(f.seat!))
    .map(f => ({ seat: f.seat!, sinceMs: Date.parse(f.ts) })).sort((a, b) => (a.seat < b.seat ? -1 : a.seat > b.seat ? 1 : 0));
}

/** BLOCK-CHURN-AT-DOOR ⑤ — the live seat-name rule (msg-store canonicalSeatId · registry aliases) · unloadable = none. */
export function liveSeatCanon(): ((seat: string) => string) | undefined {
  try { return (require('../msg/msg-store.js') as typeof import('../msg/msg-store.js')).canonicalSeatId; } catch { return undefined; }
}

/** The live contract-hand predicate (kit/seat-area/contract.ts) · unreadable = undefined (every seat counts, as before). */
export function liveHandPredicate(): ((seat: string) => boolean) | undefined {
  try { return (require('../kit/seat-area/contract.js') as typeof import('../kit/seat-area/contract.js')).liveIsContractHand(); } catch { return undefined; }
}

export function parseWindow(w: string): number {
  const m = /^(\d+(?:\.\d+)?)(m|h|d)$/.exec(w.trim());
  if (!m) throw new Error(`bad window: ${w} (use 30m · 1h · 1d)`);
  return Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd'];
}

/** Ledger-backed KPI — the TS entry pulse and the status board call. `hasWork` = {@link idleWithWorkHands}' live judgment
 *  (callers that report idle-with-work pass {@link liveHasWork}; a landed/h-only reader leaves it out — no board reads). */
export function fedKpi(opts: { window?: string; now?: Date; path?: string; rubricPath?: string; hasWork?: ((seat: string) => boolean) | undefined;
  /** FED-SNAPSHOT-SINGLE-FLIGHT light path: false = no `git log` (lands from the fact ledger ⊕ `extraLands` only). */
  gitLands?: boolean; extraLands?: readonly Fact[];
  /** RAIL-LOST-WORK-KPI — the rail ledger collection boundary (default: this host's live rail.jsonl unless `path`). */
  railLedger?: RailLedgerSource; notifyRoot?: string } = {}): FedKpi {
  const end = opts.now ?? new Date();
  const start = new Date(end.getTime() - parseWindow(opts.window ?? '1h'));
  // FED-FACTS-WINDOW-READ — hand state still crosses the window edge, but `eln fed kpi` must not slurp the monolith.
  // 24h of day-segments / reverse tail covers a hand that went idle just before this window; older hand and work:empty rows come
  // from the sidecar (one index build per ledger, then append-only).
  const since = new Date(start.getTime() - FACT_WINDOW_CARRY_MS);
  const { facts: windowed } = readFacts({ since, until: end, path: opts.path });
  const olderHands = readHandFactsBefore(opts.path, since.getTime(), end.getTime(), !!opts.path || process.env.NODE_ENV !== 'test');
  const facts = olderHands.length ? [...windowed, ...olderHands] : windowed;
  // Explicit ledger callers stay pure. Preserve PR facts for attribution, but measure output by commit.
  const commits = opts.path || opts.gitLands === false ? null : mainCommits(start, end);
  const lands = opts.path ? [] : commits?.map(({ ts, title, body, pr }) =>
    buildAttributedLandFact({ ts, subject: title, commitBody: body, pr, source: 'git:main' }) as Fact) ?? opts.extraLands ?? [];
  const k = computeFedKpi(lands.length ? [...facts, ...lands] : facts, start, end, 'OP', opts.hasWork, liveHandPredicate(), opts.path ? undefined : liveSeatCanon());
  if (!opts.path) k.watchHeal = watchHealKpi(elanousStateRoot(), +end);
  // An explicitly supplied Git snapshot is authoritative too: ledger rows can describe
  // the very same landing (including commits without a PR reference).
  if (commits || (!opts.path && opts.extraLands !== undefined)) {
    k.landed = commits?.length ?? opts.extraLands!.filter(f => f.type === 'land' && Date.parse(f.ts) >= +start && Date.parse(f.ts) < +end).length;
    k.landedPerHour = round1(k.landed / k.hours);
    k.handsPerLand = computeHandsPerLand(k.handRaises, k.landed);
  }
  if (!opts.path || opts.notifyRoot) k.notify_noise = notifyNoise(end, opts.notifyRoot);
  // Lands from git carry no decider — only ledger facts feed the achievement count.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const a = require('./actions.js') as typeof import('./actions.js');
    k.opAchievement = a.seatAchievement(facts, 'OP', start, end, a.loadRubricPolicy(opts.rubricPath));
  } catch { /* fail-open: no line */ }
  // OP-PURPOSE-ANCHOR-CONVENE — a turn that ended a KPI drop without the owner action (or «조치 없음: 이유») is a miss; it surfaces here.
  if (!opts.path) {
    try {
      const r = (require('../kit/op-purpose/live.js') as typeof import('../kit/op-purpose/live.js')).liveReadjustKpi(start, end);
      if (r) k.opReadjust = r;
    } catch { /* fail-open: no line */ }
  }
  // RAIL-LOST-WORK-KPI — parked work from the rail ledger (explicit-path callers stay pure unless they pass a ledger).
  const railLedger = opts.railLedger ?? (opts.path ? undefined : (() => { try { return liveRailLedger(); } catch { return undefined; } })());
  if (railLedger) {
    try {
      const r = railLostWorkFromLedger(railLedger);
      if (r) k.railLostWork = r;
    } catch { /* fail-open: no line */ }
  }
  return k;
}

/** WORK-NEXT-CURRENT-BOARD-FIRST — the live «has work» judgment (`eln work next`'s board walk, peek · the board as it is
 *  now) · an unloadable wiring = none (the facts alone). */
export function liveHasWork(end: Date): ((seat: string) => boolean) | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require('../kit/work-pull/board-walk-live.js') as typeof import('../kit/work-pull/board-walk-live.js')).liveSeatHasWork(end.getTime());
  } catch { return undefined; }
}

/** First-parent main merge commits in [start, end) as land facts. Fail-open (no repo → []), cached 60 s per window. */
const gitLandCache = new Map<string, { at: number; facts: Fact[] }>();
export function gitLandFacts(start: Date, end: Date, gitDir: string = fedGitDir()): Fact[] {
  return readGitLandFacts(start, end, gitDir) ?? [];
}

/** A null result indicates that the Git range could not be read. */
export function readGitLandFacts(start: Date, end: Date, gitDir: string = fedGitDir()): Fact[] | null {
  const key = `${gitDir}|${start.getTime()}|${end.getTime()}`;
  const hit = gitLandCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.facts;
  let facts: Fact[];
  try {
    if (!existsSync(gitDir)) return null;
    const r = spawnSync('git', ['--git-dir', gitDir, 'log', 'origin/main', '--first-parent', `--since=${start.toISOString()}`, `--until=${end.toISOString()}`, '--format=%x1e%cI%x1f%s%x1f%b'], { encoding: 'utf8', timeout: 5_000 });
    if (r.status !== 0) return null;
    facts = parseGitLandLog(r.stdout, start, end);
  } catch { return null; }
  if (gitLandCache.size > 64) gitLandCache.clear();
  gitLandCache.set(key, { at: Date.now(), facts });
  return facts;
}

/** Unavailable history is distinct from a measured empty window. */
export function gitLandCount(start: Date, end: Date, run?: Parameters<typeof mainCommits>[2]): number | null {
  return mainCommits(start, end, run)?.length ?? null;
}

/** Pure: `%cI\t%s` lines OR `%x1e%cI%x1f%s%x1f%b` records → land facts for commits whose subject ends «(#N)» in [start, end). */
export function parseGitLandLog(stdout: string, start: Date, end: Date): Fact[] {
  const out: Fact[] = [];
  if (stdout.includes('\x1e')) {
    for (const chunk of stdout.split('\x1e')) {
      if (!chunk.trim()) continue;
      const [ts, subj, body = ''] = chunk.split('\x1f');
      const m = subj ? /\(#(\d+)\)\s*$/.exec(subj.trim()) : null;
      const t = ts ? Date.parse(ts.trim()) : NaN;
      if (m && Number.isFinite(t) && t >= start.getTime() && t < end.getTime()) {
        out.push(buildAttributedLandFact({
          ts: new Date(t).toISOString(),
          pr: m[1]!,
          source: 'git:main',
          subject: subj ?? '',
          commitBody: body,
        }) as Fact);
      }
    }
    return out;
  }
  for (const line of stdout.split('\n')) {
    const [ts, subj] = line.split('\t');
    const m = subj ? /\(#(\d+)\)\s*$/.exec(subj) : null;
    const t = ts ? Date.parse(ts) : NaN;
    if (m && Number.isFinite(t) && t >= start.getTime() && t < end.getTime()) out.push({ ts: new Date(t).toISOString(), type: 'land', ref: m[1], source: 'git:main' });
  }
  return out;
}

function formatAchievementLine(a: import('./actions.js').SeatAchievement): string {
  const kinds = Object.entries(a.byKind).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => `${k} ${v}`).join(' · ');
  return `${a.seat} actions: ${a.actions} (${a.perHour}/h)${kinds ? ` · ${kinds}` : ''} · 성과 ${a.score}/5`;
}

// Only the CLI needs the weekly receipt scan. Keep pulse and historical chart reads ledger-only.
export function withSimulationKpi(k: FedKpi, root = elanousStateRoot(), seatState = defaultSeatStateRoot()): FedKpi {
  return { ...k, simulation: simulationKpi(root, seatState, Date.parse(k.windowEnd), parseWindow('7d')) };
}

export function formatFedKpi(k: FedKpi): string {
  const percent = (value?: number | null) => value == null ? '미측정' : `${value}%`;
  return [
    ...(k.watchHeal ? ['WATCH per hour: ' + Object.entries(k.watchHeal).map(([key, value]) => key + '=' + value).join(' / ')] : []),
    `fed kpi ${k.windowStart} → ${k.windowEnd} (${k.hours}h)`,
    ...(k.office ? officeKpiLines(k.office, k.windowStart, k.windowEnd) : []),
    ...(k.notify_noise ? [`notify_noise ${k.notify_noise.day}: ${JSON.stringify(k.notify_noise.byKind)}`] : []),
    `idle-with-work hands: ${k.idleWithWorkHands}${k.idleWithWorkSeats.length ? ` (${k.idleWithWorkSeats.join(',')})` : ''}`,
    `landed/h: ${k.landedPerHour} (${k.landed})`,
    `OP inbound/h: ${k.opInboundPerHour} (${k.opInbound})`,
    `OP turns opened by mail: ${k.opTurnsByMailPct === null ? 'n/a' : `${k.opTurnsByMailPct}%`} (${k.opTurnsByMail}/${k.opTurns})`,
    `aux: work-next ${k.aux.workNext} · claims ${k.aux.claims} · steward wakes ${k.aux.stewardWakes} · reclaims ${k.aux.reclaims} · blocks ${k.aux.blocks} · greens ${k.aux.greens}`,
    `Policy changes passing the simulation gate (7d): ${percent(k.simulation?.gatePassPct)}`,
    `Incidents caught in advance by simulation (7d): ${k.simulation?.caught ?? '미측정'}`,
    `Expectation-table pass rate: ${percent(k.simulation?.expectationPassPct)}`,
    ...(k.opReadjust ? [(require('../kit/op-purpose/index.js') as typeof import('../kit/op-purpose/index.js')).readjustKpiLine(k.opReadjust)] : []),
    ...capsuleKpiLines(k.capsule ?? capsuleKpi([])),
    ...(k.railLostWork ? [formatRailLostWork(k.railLostWork)] : []),
    ...(k.opAchievement ? [formatAchievementLine(k.opAchievement)] : []),
  ].join('\n');
}

function formatRailLostWork(k: RailLostWorkKpi): string {
  const { terminal, requeue } = k.resolvedBy;
  return `rail lost work: ${k.lostWork ?? 'UNMEASURED'} · observed lost ${k.observedLostWork} · observed work ${k.observedUniqueWork} · unresolved ${k.unresolved.length} · terminal ${terminal} · requeue ${requeue} · coverage ${k.coverage} (${k.unmeasuredScopes.length}/${k.expectedScopes.length} scopes unmeasured)`;
}

/** `eln fed show <cell|seat>` — latest facts touching that id (state answer without mail). */
export function showFed(id: string, opts: { limit?: number; path?: string } = {}): Fact[] {
  const { facts } = readFacts({ path: opts.path });
  return facts.filter(f => f.cell === id || f.seat === id || f.from === id || f.to === id || f.decidedBy === id || f.doneBy === id).slice(-(opts.limit ?? 20));
}

/** HQ digest: cells blocked in the last 30 min (fed-state `work:block` facts) — replaces per-event steward-exception mails to HQ. */
export function hqBlockLines(nowMs: number, path?: string): string[] {
  try {
    const { facts } = readFacts({ since: new Date(nowMs - 30 * 60_000), until: new Date(nowMs + 1), ...(path ? { path } : {}) });
    return facts.filter((f) => f.type === 'work' && (f.state === 'block' || f.state === 'blocked')).slice(-12).map((f) => `${f.cell ?? '?'} → ${f.to ?? '?'} (${f.seat ?? '?'})${f.kind ? ` · ${f.kind}` : ''}`);
  } catch { return []; }
}
