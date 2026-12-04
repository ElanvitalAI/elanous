// fed-state reader — the four federation KPIs (one definition for pulse · board · CLI).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { aggregateLandAttribution, buildAttributedLandFact, type LandAttributionSummary } from '../kit/land-attribution/index.js';
import { type Fact, readFacts } from './ledger.js';

export interface FedKpi {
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
    windowStart: start.toISOString(), windowEnd: end.toISOString(), hours: round1(hours),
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
  gitLands?: boolean; extraLands?: readonly Fact[] } = {}): FedKpi {
  const end = opts.now ?? new Date();
  const start = new Date(end.getTime() - parseWindow(opts.window ?? '1h'));
  // hand state carries over: read everything up to end (hand facts are few; window filter applied inside).
  const { facts } = readFacts({ until: end, path: opts.path });
  // Lands mostly happen outside `pr land` (judge poller · direct merges) and never write a land fact — the
  // KPI read landed 0/h while main took 13 merges/h (OP 11-26 08:0x). main's first-parent «(#N)» commits are
  // the land truth; fold them in (deduped by ref in computeFedKpi). Explicit-path callers (tests) stay pure.
  const lands = opts.path ? [] : opts.gitLands === false ? [...(opts.extraLands ?? [])] : gitLandFacts(start, end);
  const k = computeFedKpi(lands.length ? [...facts, ...lands] : facts, start, end, 'OP', opts.hasWork, liveHandPredicate(), opts.path ? undefined : liveSeatCanon());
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
/** The HQ checkout the land counts read (ELANOUS_FED_GIT_DIR overrides) — one place for both git readers below. */
export const fedGitDir = (): string => process.env.ELANOUS_FED_GIT_DIR || join(homedir(), 'elanous-hq', 'repo.git');
export function gitLandFacts(start: Date, end: Date, gitDir: string = fedGitDir()): Fact[] {
  const key = `${gitDir}|${Math.floor(start.getTime() / 60_000)}|${Math.floor(end.getTime() / 60_000)}`;
  const hit = gitLandCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.facts;
  let facts: Fact[] = [];
  try {
    if (!existsSync(gitDir)) return [];
    const r = spawnSync('git', ['--git-dir', gitDir, 'log', 'origin/main', '--first-parent', `--since=${start.toISOString()}`, `--until=${end.toISOString()}`, '--format=%x1e%cI%x1f%s%x1f%b'], { encoding: 'utf8', timeout: 5_000 });
    if (r.status === 0) facts = parseGitLandLog(r.stdout, start, end);
  } catch { facts = []; }
  if (gitLandCache.size > 64) gitLandCache.clear();
  gitLandCache.set(key, { at: Date.now(), facts });
  return facts;
}

/**
 * KPI-MEASURE-GIT-FIRST (12-04 18:43 실측: git 13 lands/h · `eln fed kpi` light «landed/h 0» — the pulse throughput row it fell back on
 * stopped at 08:06Z because op-pulse's measure node times out at 120 s on the loaded HQ, and the fact ledger holds no land facts by
 * design). Lands per window straight from main's first-parent «(#N)» commits — the same reading `--advanced` uses — with an explicit
 * «unmeasured» (null) when git cannot answer, so no reader ever turns a missing writer into 0. Distinct PR numbers.
 */
export function gitLandCount(start: Date, end: Date, run: (args: string[]) => { status: number | null; stdout: string } = (args) => {
  const gitDir = fedGitDir();
  if (!existsSync(gitDir)) return { status: null, stdout: '' };
  const r = spawnSync('git', ['--git-dir', gitDir, ...args], { encoding: 'utf8', timeout: 20_000 }); // 출처: one local first-parent log · 20 s on a load-90 HQ
  return { status: r.status, stdout: String(r.stdout ?? '') };
}): number | null {
  try {
    const r = run(['log', 'origin/main', '--first-parent', `--since=${start.toISOString()}`, `--until=${end.toISOString()}`, '--format=%x1e%cI%x1f%s%x1f%b']);
    if (r.status !== 0) return null;
    return new Set(parseGitLandLog(r.stdout, start, end).map(f => f.ref ?? JSON.stringify(f))).size;
  } catch { return null; }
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

export function formatFedKpi(k: FedKpi): string {
  return [
    `fed kpi ${k.windowStart} → ${k.windowEnd} (${k.hours}h)`,
    `idle-with-work hands: ${k.idleWithWorkHands}${k.idleWithWorkSeats.length ? ` (${k.idleWithWorkSeats.join(',')})` : ''}`,
    `landed/h: ${k.landedPerHour} (${k.landed})`,
    `OP inbound/h: ${k.opInboundPerHour} (${k.opInbound})`,
    `OP turns opened by mail: ${k.opTurnsByMailPct === null ? 'n/a' : `${k.opTurnsByMailPct}%`} (${k.opTurnsByMail}/${k.opTurns})`,
    `aux: work-next ${k.aux.workNext} · claims ${k.aux.claims} · steward wakes ${k.aux.stewardWakes} · reclaims ${k.aux.reclaims} · blocks ${k.aux.blocks} · greens ${k.aux.greens}`,
    ...(k.opAchievement ? [formatAchievementLine(k.opAchievement)] : []),
    ...(k.opReadjust ? [(require('../kit/op-purpose/index.js') as typeof import('../kit/op-purpose/index.js')).readjustKpiLine(k.opReadjust)] : []),
  ].join('\n');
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
