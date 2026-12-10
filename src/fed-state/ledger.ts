// fed-state — one federation state ledger (SIGNAL-STATE-NOT-MAIL · 대표 11-25 20:4x).
//
// S: the same facts (lands, cell states, hand idle/busy, mail flow, steward wakes) lived in mail, cards,
//    the board, logs and ad-hoc scripts — every count disagreed.
// C: «OP inbound/h» and «% OP turns opened by mail» could not even be measured.
// A: append-only typed facts under the resolver state root (`<stateRoot>/fed-state/facts.jsonl`);
//    every writer is fail-open (a ledger fault never breaks mail, checklist or work), one reader (kpi.ts).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';

export const FACT_TYPES = ['land', 'green', 'cell', 'hand', 'judge', 'slot', 'mail', 'turn', 'beat', 'phase', 'steward', 'work', 'hold', 'decision', 'board'] as const;
export type FactType = typeof FACT_TYPES[number];

export interface Fact {
  ts: string;            // ISO
  type: FactType;
  seat?: string;
  cell?: string;
  /** land: pr · cell: claim|block|release|green · hand: idle|busy · mail: post|ack · turn: mail|other ·
   *  steward: wake|reclaim · work: claimed|empty|block · slot: pregate|land · judge: enqueue|verdict · phase: burst|rhythm ·
   *  cell: assign|veto|reassign (FED-FACT-OP-ACTIONS) · decision: resolve|reject|escalate|raise|propose|decide|record ·
   *  board: flip (CURRENT-RELEASE-ONE-SOURCE · from → to) */
  state?: string;
  from?: string;
  to?: string;
  kind?: string;
  /** hand idle: is READY work waiting for this hand? */
  workReady?: boolean;
  /** IDLE-WITH-WORK-CLAIM-FOR — hand idle: background tasks (capsules · agents) still running in its session (> 0 = not idle-with-work). */
  background?: number;
  ref?: string;
  source?: string;       // writer id (msg-store · checklist · work-next · steward · cli · backfill:<src>)
  /** FED-FACT-ATTRIBUTION — who decided this state change (the judge, the HOLD writer) · who did the work it closes
   *  (the cell owner) · who supervises the decider (the L0 seat of a loop agent). `fed eval` 성과 reads these. */
  decidedBy?: string;
  doneBy?: string;
  supervisedBy?: string;
  /** HAND-POOL-LEDGER-SCALE — the usage fields of a hand's work event (work: claimed … done) and of the pool's own rows
   *  (hand: opened · first-turn-failed · closed · demand · incident): who lent the hand (the cell's coordinator), what ran it,
   *  what it cost, how the cell ended, and the demand DSP measured (ready cells · idle hands · live hands). */
  coordinator?: string;
  runtime?: string;
  model?: string;
  costUsd?: number;
  /** HAND-BUDGET-PER-PROVIDER-COST — hand/opened (source hand-pool): the provider the seat door launched the hand on. */
  provider?: string;
  result?: string;
  ready?: number;
  waitMinutes?: readonly number[];
  idle?: number;
  hands?: number;
  /** HAND-DONE-AUTO-REPORT — hand/done (source pregate): the kept pregate receipt (lane dir or receipt.json). */
  receipt?: string;
  /** LAND-AUTHOR-ATTRIBUTION — structured commit/PR fingerprint preserved on land facts. */
  run?: string;
  host?: string;
  authorBucket?: string;
  attributionWarning?: string;
  mixedAuthors?: readonly string[];
}

export function fedStatePath(root: string = elanousStateRoot()): string { return join(root, 'fed-state', 'facts.jsonl'); }

export function isFactType(t: string): t is FactType { return (FACT_TYPES as readonly string[]).includes(t); }

/** Append one fact. Fail-open: returns false (never throws) on any fault. */
export function recordFact(fact: Omit<Fact, 'ts'> & { ts?: string }, path?: string): boolean {
  try {
    if (process.env.ELANOUS_FED_STATE_OFF === '1') return false;
    // unit tests never touch the real ledger unless they pass an explicit path.
    if (!path && process.env.NODE_ENV === 'test' && !process.env.ELANOUS_FED_STATE_IN_TEST) return false;
    const p = path ?? fedStatePath();
    mkdirSync(dirname(p), { recursive: true });
    const row: Fact = { ...fact, ts: fact.ts ?? new Date().toISOString() } as Fact;
    appendFileSync(p, JSON.stringify(row) + '\n');
    return true;
  } catch { return false; }
}

/** Read facts with ts in [since, until). Malformed lines are skipped (counted in `skipped`). */
export function readFacts(opts: { since?: Date; until?: Date; path?: string } = {}): { facts: Fact[]; skipped: number } {
  const p = opts.path ?? fedStatePath();
  if (!existsSync(p)) return { facts: [], skipped: 0 };
  const facts: Fact[] = []; let skipped = 0;
  const lo = opts.since?.getTime() ?? -Infinity; const hi = opts.until?.getTime() ?? Infinity;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line) as Fact; const t = Date.parse(f.ts);
      if (!Number.isFinite(t) || !isFactType(String(f.type))) { skipped++; continue; }
      if (t >= lo && t < hi) facts.push(f);
    } catch { skipped++; }
  }
  return { facts, skipped };
}
