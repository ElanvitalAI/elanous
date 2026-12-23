// HANDS-POOL-DYNAMIC (대표 12-03 17:5x «리셋이 왜 되죠? 손 풀은 다이나믹하게 설정되어 있고 기존 풀을 승계해야 하지 않나요?»).
//
// S: DSP (loop-agent hand-steward) gates idle eln hand tabs by an «active pool» — max seats ⊕ seats per brain.
// C: the pool was read straight from the shipped YAML on every tick (hand-steward readActivePool → llmActivePool →
//    graphs/policies/llm/hands.yaml active_pool in the INSTALL dir). 12-03 17:30 the regular rail installed a new build and the
//    shipped `size: 12 · terra 4 · luna 2` replaced the 30-seat pool the operators had set an hour earlier → 27 hands idle again.
//    A pool is a live fact (which subscriptions have room · how many hand panes are up), never a constant an install can reset.
// Q: who owns the live pool, where does it live, and what does a fresh install read?
// A: ① the YAML block is the LIMIT (size = max seats · models = per-brain caps · paid on/off) ② GUARDIAN (supply owner) computes
//    the live pool every hand-pool tick from live facts — a brain whose subscription is out → 0 · a credits-billed brain → 0 unless
//    `paid: allow` · size = min(max seats, live hand panes, Σ open caps) — and persists it under the STATE root
//    (<state>/loop-agents/guardian/active-pool.json) ③ DSP reads that record clamped to the current limits; with no record yet it
//    only legacy fixed pools read the limits. Paced supply expires even across installs.
//
// 세 얼굴: 관측 = the record (why[] per brain · facts) ⊕ `hand-pool` tick outcome `activePool` · 판단 근거 = the limits YAML ⊕ the
//          status-line usage snapshot (<state>/status/llm-usage.json) ⊕ the tick's live pane count · 수복과 인계 = the next tick
//          recomputes (5 min) · legacy fixed pools inherit limits, paced pools require a fresh allocation.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ActivePoolPolicy } from './llm-pack.js';

/** The live pool record (GUARDIAN writes · DSP reads). */
export interface ActivePoolRecord {
  readonly expiresAt?: string;
  readonly supply?: { pool: ActivePoolPolicy; accounts: Record<string, string>; order: string[] };
  readonly v: 1;
  readonly at: string;
  readonly by: string;
  readonly size: number;
  readonly models: Readonly<Record<string, number>>;
  /** one line per brain: cap → live seats and why */
  readonly why: readonly string[];
  readonly facts: { readonly liveHands: number | null; readonly maxSeats: number; readonly openCaps: number };
}

export const activePoolStatePath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'active-pool.json');

/** The live facts the computation reads (ports — the sims inject them). */
export interface ActivePoolFacts {
  /** used share (0..1) of a provider's best subscription account · null = unknown (allowed — pickHandModel's rule) */
  readonly usedShare: (provider: string) => number | null;
  /** an account at or above this share gets no new cells (resource-facts caps.accountCap) */
  readonly cap: number;
  /** hand panes up now (idle ⊕ working) · null = not measured (no bound) */
  readonly liveHands: number | null;
}

const PAID_PROVIDERS = new Set(['openrouter']);

/** Pure: limits ⊕ live facts → the live pool. Never throws. */
export function computeActivePool(limits: ActivePoolPolicy, facts: ActivePoolFacts): { models: Record<string, number>; size: number; why: string[]; openCaps: number } {
  const models: Record<string, number> = {};
  const why: string[] = [];
  for (const [alias, cap] of Object.entries(limits.models)) {
    const provider = limits.modelSpecs[alias]?.provider ?? null;
    if (provider && PAID_PROVIDERS.has(provider) && limits.paid !== 'allow') {
      models[alias] = 0; why.push(`${alias} ${cap}→0 (paid ${provider} · paid: off)`); continue;
    }
    let share: number | null = null;
    try { share = provider ? facts.usedShare(provider) : null; } catch { share = null; }
    if (share !== null && share >= facts.cap) {
      models[alias] = 0; why.push(`${alias} ${cap}→0 (${provider} ${Math.round(share * 100)}% ≥ cap ${Math.round(facts.cap * 100)}%)`); continue;
    }
    models[alias] = cap;
    why.push(`${alias} ${cap} (${provider ?? '?'} ${share === null ? 'usage unknown' : `${Math.round(share * 100)}%`})`);
  }
  const openCaps = Object.values(models).reduce((a, n) => a + n, 0);
  const size = Math.max(0, Math.min(limits.size, openCaps, facts.liveHands ?? Number.POSITIVE_INFINITY));
  why.push(`size ${size} = min(max ${limits.size} · open caps ${openCaps} · live hands ${facts.liveHands ?? '?'})`);
  return { models, size, why, openCaps };
}

/** Pure: a persisted record seen through the CURRENT limits (a policy cap lowered since the record was written wins). */
export function clampToLimits(rec: Pick<ActivePoolRecord, 'size' | 'models'>, limits: ActivePoolPolicy): ActivePoolPolicy {
  const models: Record<string, number> = {};
  for (const [alias, cap] of Object.entries(limits.models)) {
    const live = rec.models[alias];
    models[alias] = typeof live === 'number' && Number.isFinite(live) ? Math.max(0, Math.min(Math.floor(live), cap)) : 0;
  }
  return { ...limits, size: Math.max(0, Math.min(Math.floor(rec.size), limits.size)), models };
}

export function readActivePoolRecord(path: string, now = Date.now()): ActivePoolRecord | null {
  try {
    if (!existsSync(path)) return null;
    const r = JSON.parse(readFileSync(path, 'utf8')) as Partial<ActivePoolRecord>;
    if (r?.v !== 1 || typeof r.size !== 'number' || !r.models || typeof r.models !== 'object') return null;
    if (r.supply || r.expiresAt !== undefined) {
      if (!r.supply?.pool?.paced || !r.supply.pool.ttlMs || !r.supply.accounts || !r.at || !r.expiresAt) return null;
      const { pool, order } = r.supply;
      if (!Array.isArray(order) || order.length !== r.size || r.size > pool.size) return null;
      const counts: Record<string, number> = {};
      for (const word of order) {
        if (!Object.hasOwn(pool.modelSpecs, word) || !Object.hasOwn(r.models, word)) return null;
        counts[word] = (counts[word] ?? 0) + 1;
      }
      if (Object.entries(r.models).some(([word, n]) => n !== (counts[word] ?? 0) || n > (pool.models[word] ?? 0))) return null;
      const at = Date.parse(r.at), end = Date.parse(r.expiresAt);
      if (!(at <= now && now < end && end <= at + r.supply.pool.ttlMs)) return null;
    }
    return r as ActivePoolRecord;
  } catch { return null; }
}

export function writeActivePoolRecord(path: string, rec: ActivePoolRecord): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(rec)}\n`);
    renameSync(tmp, path);
    return true;
  } catch { return false; }
}

/** DSP's read: the persisted live pool clamped to the current limits · no record → the limits · missing policy → fresh paced mix or zero. */
export function activePoolFrom(limits: ActivePoolPolicy | null, rec: ActivePoolRecord | null): ActivePoolPolicy | null {
  limits ??= rec?.supply?.pool ?? { paced: true, size: 0, models: {}, modelSpecs: {}, others: 'no-new-cell', spread: 'any' };
  if (limits.paced && !rec?.supply) return { ...limits, size: 0, models: {} };
  return rec ? clampToLimits(rec, limits) : limits;
}

function liveLimits(dir?: string): ActivePoolPolicy | null {
  const { llmActivePool } = require('./llm-pack.js') as typeof import('./llm-pack.js');
  return dir ? llmActivePool(dir) : llmActivePool();
}
function liveStateRoot(): string {
  return (require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js')).elanousStateRoot();
}

/** The live pool DSP gates by (hand-steward readActivePool). Never throws. */
export function liveActivePool(opts: { readonly stateRoot?: string; readonly dir?: string; readonly now?: number } = {}): ActivePoolPolicy | null {
  let limits: ActivePoolPolicy | null;
  try { limits = liveLimits(opts.dir); } catch { limits = null; }
  let rec: ActivePoolRecord | null = null;
  try { rec = readActivePoolRecord(activePoolStatePath(opts.stateRoot ?? liveStateRoot()), opts.now); } catch { rec = null; }
  return activePoolFrom(limits, rec);
}

/** GUARDIAN's step (hand-pool tick): compute from live facts and (write = true) persist. Never throws. */
export function refreshActivePool(opts: {
  readonly liveHands: number | null; readonly write: boolean; readonly now?: Date;
  readonly stateRoot?: string; readonly dir?: string; readonly usedShare?: (provider: string) => number | null; readonly cap?: number;
}): { readonly record: ActivePoolRecord | null; readonly wrote: boolean; readonly line: string } {
  try {
    const limits = liveLimits(opts.dir);
    if (!limits || limits.paced) {
      const record = latestHandSupply(opts.stateRoot, opts.now?.getTime());
      const line = limits ? supplyLine(record) : record ? 'Policy unavailable, using fresh mix' : 'Policy unavailable, no fresh mix';
      return { record, wrote: false, line };
    }
    // the live fuel ports load only when the caller did not inject them (the sims do)
    const m = opts.usedShare && opts.cap !== undefined ? null : require('../../seat/model-by-difficulty.js') as typeof import('../../seat/model-by-difficulty.js');
    const computed = computeActivePool(limits, { usedShare: opts.usedShare ?? m!.liveUsedShare, cap: opts.cap ?? m!.accountCap(), liveHands: opts.liveHands });
    const record: ActivePoolRecord = {
      v: 1, at: (opts.now ?? new Date()).toISOString(), by: 'GUARDIAN', size: computed.size, models: computed.models, why: computed.why,
      facts: { liveHands: opts.liveHands, maxSeats: limits.size, openCaps: computed.openCaps },
    };
    const wrote = opts.write ? writeActivePoolRecord(activePoolStatePath(opts.stateRoot ?? liveStateRoot()), record) : false;
    const seats = Object.entries(computed.models).filter(([, n]) => n > 0).map(([a, n]) => `${a} ${n}`).join(' · ');
    return { record, wrote, line: `active pool ${computed.size} (${seats || 'none'})${opts.write ? (wrote ? '' : ' · write failed') : ' · plan only'}` };
  } catch (e) {
    return { record: null, wrote: false, line: `active pool: refresh failed — ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}` };
  }
}

export function latestHandSupply(root = liveStateRoot(), now = Date.now()) {
  const record = readActivePoolRecord(activePoolStatePath(root), now);
  return record?.supply ? record : null;
}
export const supplyLine = (r: ActivePoolRecord | null) => r
  ? `Hand supply ${r.at} ${JSON.stringify(r.models)}\n  ${r.why.join('\n  ')}` : 'Hand supply pending convergence';
