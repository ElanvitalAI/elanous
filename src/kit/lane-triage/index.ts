import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { loadSecurity4Paths, type Security4Table } from '../../judge-butler/done-when.js';
import { carClass, parseLandTrainPolicy, type LandTrainPolicy } from '../../land-graph/train/plan.js';
import type { JevQuestion } from '../../decide/jev.js';
import { jevDecide, jevTopChoice, readJevSites, type JevDecideDeps } from '../jev-decide/index.js';

export const activeLanes = ['express', 'standard', 'heavy'] as const;
export type ActiveLane = typeof activeLanes[number];
export interface LaneInput {
  kind: 'cell' | 'pr' | 'review' | 'gate-job' | 'repair';
  paths: readonly string[];
  ownDeltaChars?: number;
  reviewDeltaCap?: number;
  hotPathCount?: number;
  security4?: boolean;
  receipt?: { sameDiff: boolean; green: boolean; proofExit0: boolean };
  review?: { round: number; state: 'none' | 'pending' | 'pass' | 'fail' | 'over-cap'; lastFailWhy?: string };
  /** The caller supplies a door only when its fingerprint matches the current card. */
  door?: { reason: string; fp: string; since: string };
  waitingOn?: { kind: 'author' | 'prereq' | 'hold' | 'receipt' | 'review'; ref: string };
  carries?: number;
  draft?: boolean;
}
export interface LaneVerdict {
  lane: ActiveLane | 'blocked';
  why: string;
  by: 'rule' | 'jev' | 'fallback';
  wake?: Array<{ kind: string; ref?: string }>;
  splitSignal?: string;
}
type Border = 'cost' | 'retry' | 'split';
export interface LanePolicy {
  rules: readonly LaneVerdict['lane'][];
  deltaMax: number;
  judgeShares: Record<ActiveLane, number>;
  jitterMs: number;
  releaseMax: number;
  heavyCarries: number;
  heavyFraction: number;
  greyFraction: number;
  retryReasons: readonly string[];
  train: LandTrainPolicy;
  security: Security4Table;
}

const root = join(import.meta.dir, '../../../graphs/policies');
export function loadLanePolicy(path = join(root, 'lane-triage.yaml')): LanePolicy | null {
  try {
    const doc = parse(readFileSync(path, 'utf8'));
    const shares = doc.shares.judge;
    const { release_jitter_min: jitter, release_per_tick_max: cap } = doc.blocked;
    const { review_delta_fraction: heavy, grey_delta_fraction: grey } = doc.heavy;
    const delta = doc.express.delta_chars_max;
    const carries = doc.split_signal.heavy_carries;
    const retry = doc.border?.retry_reasons;
    const fractions = activeLanes.map(lane => shares[lane]);
    if (doc.version !== 1 || JSON.stringify(doc.rules) !== '["blocked","heavy","express","standard"]'
      || !fractions.every(n => Number.isFinite(n) && n > 0 && n <= 1)
      || fractions.reduce((a, b) => a + b, 0) > 1
      || ![delta, jitter, cap, carries].every(n => Number.isSafeInteger(n) && n >= 0)
      || !Array.isArray(retry) || !retry.every((r: unknown) => typeof r === 'string' && r.length > 0)
      || cap === 0 || carries === 0 || !(grey > 0 && heavy > grey && heavy <= 1)) throw new Error('Invalid lane policy');
    return { rules: doc.rules, deltaMax: delta, judgeShares: shares, jitterMs: jitter * 60_000,
      releaseMax: cap, heavyCarries: carries, heavyFraction: heavy, greyFraction: grey, retryReasons: retry.map((r: string) => r.toLowerCase()),
      train: parseLandTrainPolicy(readFileSync(join(root, 'land-train.yaml'), 'utf8')), security: loadSecurity4Paths() };
  } catch {
    debug.log('lane', 'policy-missing', { path });
    return null;
  }
}

const rule = (lane: LaneVerdict['lane'], why: string): LaneVerdict => ({ lane, why, by: 'rule' });
const blocked = (kind: string, ref?: string): LaneVerdict =>
  ({ ...rule('blocked', kind), wake: [{ kind, ref }] });

function classify(input: LaneInput, policy: LanePolicy): { verdict: LaneVerdict; border?: Border } {
  if (input.door) return { verdict: blocked('door', input.door.fp) };
  if (input.draft) return { verdict: blocked('ready') };
  if (input.waitingOn) return { verdict: blocked(input.waitingOn.kind, input.waitingOn.ref) };
  if (input.review?.state === 'over-cap') return { verdict: blocked('author') };
  const car = carClass({ files: [...input.paths] }, policy.train);
  const ratio = input.reviewDeltaCap && input.ownDeltaChars !== undefined ? input.ownDeltaChars / input.reviewDeltaCap : 0;
  const security = input.security4 || input.paths.some(path => policy.security.some(row => row.re.test(path)));
  const heavy = security ? 'Security path' : car === 'hub' ? 'Hub path'
    : ratio >= policy.heavyFraction ? 'Large review delta' : (input.hotPathCount ?? 0) > 1 ? 'Hot paths' : null;
  if (heavy) {
    const verdict = rule('heavy', heavy);
    return { verdict, ...((input.carries ?? 0) >= policy.heavyCarries ? { border: 'split' as const } : {}) };
  }
  const standard = rule('standard', 'Ordinary card');
  if (input.review?.state === 'fail') {
    const why = input.review.lastFailWhy?.toLowerCase() ?? '';
    if (input.review.round > 1 && why && policy.retryReasons.some(r => why.includes(r))) return { verdict: standard, border: 'retry' };
    return { verdict: blocked('author') };
  }
  if (input.hotPathCount === 1 && ratio >= policy.greyFraction) return { verdict: standard, border: 'cost' };
  const receipt = input.receipt;
  if (input.paths.length && (input.paths.every(path => path.startsWith('docs/')) || car === 'scene'
    || (receipt?.sameDiff && receipt.green && receipt.proofExit0 && (input.ownDeltaChars ?? Infinity) <= policy.deltaMax))) {
    return { verdict: rule('express', 'Low cost card') };
  }
  return { verdict: standard };
}

/** The conservative lane per border: a split question is asked about an item already classified heavy, so without a
 *  confident answer it stays heavy (never demoted) · the cost and retry borders fall back to standard (LANE-TRIAGE §3.3). */
const fallback = (why: string, border?: Border): LaneVerdict => ({ lane: border === 'split' ? 'heavy' : 'standard', why, by: 'fallback' });

/** Pure card classification. Synchronous consumers get the conservative verdict for a border case. */
export function classifyLane(input: LaneInput, policy: LanePolicy): LaneVerdict {
  const { verdict, border } = classify(input, policy);
  return border ? fallback('Decision model needed', border) : verdict;
}

export async function classifyLanes(cards: ReadonlyMap<string, LaneInput>, policy: LanePolicy, deps: JevDecideDeps = {}, stage = 'judge'): Promise<Map<string, LaneVerdict>> {
  const rows = [...cards].map(([id, input]) => ({ id, input, ...classify(input, policy) }));
  const borders = rows.filter(row => row.border !== undefined);
  const questions: Record<string, JevQuestion> = {};
  const state: Record<string, LaneInput> = {};
  const site = borders.length ? (deps.table ?? readJevSites()).sites['lane-triage'] : undefined;
  for (const [i, row] of borders.entries()) {
    const q = site?.questions[row.border!];
    if (!q || (q.type === 'choice' && !('criteria' in q))) continue;
    const key = `card_${i}`;
    state[key] = row.input;
    questions[key] = { ...q, instructions: `${q.instructions} Use only state.${key}.` } as JevQuestion;
  }
  const result = site && Object.keys(questions).length ? await jevDecide({ site, questions, state }, deps) : null;
  const probabilities = new Map<string, number>();
  for (const [i, row] of borders.entries()) {
    const answer = result?.ok ? result.response.answers?.[`card_${i}`] : undefined;
    const choice = jevTopChoice(answer);
    const p = row.border === 'cost' ? choice.p : row.border === 'retry' ? answer?.noul : answer?.confidence;
    if (p !== undefined) probabilities.set(row.id, p);
    row.verdict = fallback(result && !result.ok ? result.reason : 'No confident lane decision', row.border);
    if (site && row.border === 'retry' && answer?.type === 'noul' && typeof p === 'number' && p <= 1 - site.threshold) {
      row.verdict = { lane: 'blocked', why: 'Structural review failure', by: 'jev', wake: [{ kind: 'author' }] };
      continue;
    }
    if (!site || p === undefined || !Number.isFinite(p) || p < site.threshold) continue;
    if (row.border === 'cost' && (choice.word === 'heavy' || choice.word === 'standard')) {
      row.verdict = { lane: choice.word, why: 'Estimated judging cost', by: 'jev' };
    } else if (row.border === 'retry' && answer?.type === 'noul') {
      row.verdict = { lane: 'standard', why: 'Transient review failure', by: 'jev' };
    } else if (row.border === 'split' && answer?.type === 'score' && typeof answer.score === 'number') {
      const q = site.questions.split;
      row.verdict = { lane: 'heavy', why: 'Repeated heavy carry', by: 'jev',
        ...(q?.type === 'score' && answer.score >= q.criteria.length - 2 ? { splitSignal: 'lane-heavy' } : {}) };
    }
  }
  for (const { id, verdict } of rows) debug.log('lane', 'classify', { item: id, stage, ...verdict, p: probabilities.get(id) });
  return new Map(rows.map(({ id, verdict }) => [id, verdict]));
}

export type LaneWakeKind = 'receipt' | 'review' | 'author' | 'prereq' | 'door' | 'hold' | 'ready';
export interface LaneWakeEvent { id: string; item: string; kind: LaneWakeKind; ref?: string }
export interface LaneWakeReturn { id: string; event: LaneWakeEvent | { kind: 'clock' }; verdict: LaneVerdict }

/** One ledger owns blocked inputs and consumes each wake event at most once. */
export class LaneWakeLedger {
  private readonly blocked = new Map<string, { input: LaneInput; due: number }>();
  private readonly pending = new Map<string, { event: LaneWakeEvent; due: number }>();
  private readonly seen = new Set<string>();

  constructor(private readonly policy: LanePolicy, private readonly random: () => number = Math.random) {}

  block(id: string, input: LaneInput, now: number): LaneVerdict {
    const verdict = classifyLane(input, this.policy);
    if (verdict.lane === 'blocked') {
      this.blocked.set(id, { input, due: now + Math.max(1, Math.floor(this.random() * this.policy.jitterMs)) });
    } else {
      this.blocked.delete(id);
      this.pending.delete(id);
    }
    return verdict;
  }

  event(event: LaneWakeEvent, now = Date.now()): boolean {
    if (this.seen.has(event.id)) return false;
    this.seen.add(event.id);
    const entry = this.blocked.get(event.item);
    if (!entry) return false;
    const wake = classifyLane(entry.input, this.policy).wake ?? [];
    const matches = wake.some(w => (w.kind === event.kind || (w.kind === 'door' && event.kind === 'receipt'))
      && ((w.kind === 'door' && event.kind === 'receipt') || w.ref === undefined || w.ref === event.ref));
    if (!matches || this.pending.has(event.item)) return false;
    this.pending.set(event.item, { event, due: event.kind === 'receipt' ? now : now + Math.floor(this.random() * this.policy.jitterMs) });
    return true;
  }

  tick(now: number): LaneWakeReturn[] {
    const returned: LaneWakeReturn[] = [];
    for (const [id, pending] of this.pending) {
      if (returned.length >= this.policy.releaseMax) break;
      const entry = this.blocked.get(id);
      if (!entry) { this.pending.delete(id); continue; }
      if (now < pending.due) continue;
      this.pending.delete(id);
      returned.push({ id, event: pending.event, verdict: this.block(id, entry.input, now) });
    }
    for (const [id, entry] of this.blocked) {
      if (returned.length >= this.policy.releaseMax) break;
      if (this.pending.has(id) || now < entry.due || returned.some(row => row.id === id)) continue;
      returned.push({ id, event: { kind: 'clock' }, verdict: this.block(id, entry.input, now) });
    }
    return returned;
  }
}
