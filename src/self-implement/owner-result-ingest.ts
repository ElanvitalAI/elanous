// OWNER-RESULT-INGEST (LANDLINE-HAND-LANE-ABSORB) — an owner result file rides the existing land-batch train as a
// first-class rider. The hand-lane moves are enforced on top of the train's own lanes (no new merge/gate engine):
//   inspect · name-check — a rider name must match a rules `name:` pattern; unmatched names are refused (fail closed),
//                          and an empty or selector-broken rules file stops the whole tick (C2/E2 → fail closed)
//   typing              — riders of different 828a bundle types never share a batch: one land-batch train per type
//   review-first        — riders the rules' review-first selector names stay excluded (review-pending) until reviewed
//   collect             — an already-landed result is collected into the results ledger exactly once, in input order
//   10-min table        — the tick budget: at most `maxRiders` riders (rides + collects) per tick; the rest defer
import { runLandBatchTrain, type LandBatchCandidate } from './land-batch-train.js';
import type { TrainIntegration } from './merge-train.js';

export type OwnerResultRider = {
  readonly pr: number;
  /** The result-file name, e.g. `owner:relay 828:badge` — inspected against the rules' name patterns. */
  readonly name: string;
  /** The 828a bundle type this result belongs to; different types never share a batch. */
  readonly bundleType: string;
  readonly files: readonly string[];
  /** The result already landed on main → collect, don't re-ride. */
  readonly landed: boolean;
};

export type OwnerResultRules = {
  readonly namePatterns: readonly RegExp[];
  /** contains-token for the review-first selector; undefined = no rider is review-first. */
  readonly reviewFirstToken?: string;
};

export type OwnerResultParseError = 'empty' | 'selector';

/** `name: <anchored pattern>` lines build the name inspection; `review-first: contains:<token>` sets the selector. */
export function parseOwnerResultRules(lines: readonly string[]): { readonly rules?: OwnerResultRules; readonly error?: OwnerResultParseError } {
  const namePatterns: string[] = [];
  let reviewFirst: string | undefined;
  let selectorBroken = false;
  for (const line of lines) {
    const name = /^name:\s*(.+)$/u.exec(line);
    if (name) { namePatterns.push(name[1]!.trim()); continue; }
    const rf = /^review-first:\s*(.*)$/u.exec(line);
    if (rf) {
      const m = /^contains:(\S+)$/u.exec(rf[1]!.trim());
      if (m) reviewFirst = m[1]!;
      else selectorBroken = true;
    }
  }
  if (!namePatterns.length) return { error: 'empty' };
  if (selectorBroken) return { error: 'selector' };
  return { rules: { namePatterns: namePatterns.map(p => new RegExp(`^${p}$`, 'u')), ...(reviewFirst ? { reviewFirstToken: reviewFirst } : {}) } };
}

export type OwnerResultSide = { readonly pr: number; readonly reason: 'name-inspection' | 'review-first' | 'tick-budget' };

/** Pure partition of one tick's riders in input order: refuse → exclude → collect/ride → budget-defer. */
export function partitionOwnerResults(rows: readonly OwnerResultRider[], rules: OwnerResultRules, opts: { readonly maxRiders: number }): {
  readonly refused: readonly OwnerResultSide[];
  readonly excluded: readonly OwnerResultSide[];
  readonly collect: readonly OwnerResultRider[];
  readonly ride: readonly OwnerResultRider[];
  readonly deferred: readonly OwnerResultSide[];
} {
  const refused: OwnerResultSide[] = [];
  const excluded: OwnerResultSide[] = [];
  const collect: OwnerResultRider[] = [];
  const ride: OwnerResultRider[] = [];
  const deferred: OwnerResultSide[] = [];
  let budget = opts.maxRiders;
  for (const r of rows) {
    if (!rules.namePatterns.some(p => p.test(r.name))) { refused.push({ pr: r.pr, reason: 'name-inspection' }); continue; }
    if (rules.reviewFirstToken !== undefined && r.name.includes(rules.reviewFirstToken)) { excluded.push({ pr: r.pr, reason: 'review-first' }); continue; }
    if (budget <= 0) { deferred.push({ pr: r.pr, reason: 'tick-budget' }); continue; }
    budget--;
    (r.landed ? collect : ride).push(r);
  }
  return { refused, excluded, collect, ride, deferred };
}

export interface OwnerResultTickPorts {
  readonly integrate: (group: readonly { readonly number: number }[]) => TrainIntegration;
  readonly gate: (commitSha: string, numbers: number[]) => 'pass' | 'fail' | 'unmeasured';
  readonly land: (r: OwnerResultRider) => boolean;
  readonly collectResults: (rows: readonly OwnerResultRider[]) => void;
  /** Train observation pass-through — the train engine needs an observer outside a log-store host. */
  readonly observe?: (data: import('./merge-train.js').TrainObservation) => void;
}

export interface OwnerResultTickReport {
  readonly refused: readonly OwnerResultSide[];
  readonly excluded: readonly OwnerResultSide[];
  readonly deferred: readonly OwnerResultSide[];
  /** Prs collected to the results ledger, in input order, exactly once. */
  readonly collected: readonly number[];
  readonly landed: readonly { readonly pr: number; readonly landed: boolean; readonly lane: 'batch' | 'serial' }[];
}

/** One hand-lane tick: every move happens inside this call — no hand step outside the train. */
export async function runOwnerResultTick(rows: readonly OwnerResultRider[], ports: OwnerResultTickPorts,
  opts: { readonly maxRiders: number; readonly rulesLines: readonly string[] }): Promise<OwnerResultTickReport> {
  const parsed = parseOwnerResultRules(opts.rulesLines);
  // Fail closed: an empty rules file refuses everything (name-inspection); a broken review-first selector
  // excludes everything (everything waits) — nothing rides, nothing collects (C2/E2).
  if (!parsed.rules) {
    const brokenSelector = parsed.error === 'selector';
    return {
      refused: brokenSelector ? [] : rows.map(r => ({ pr: r.pr, reason: 'name-inspection' as const })),
      excluded: brokenSelector ? rows.map(r => ({ pr: r.pr, reason: 'review-first' as const })) : [],
      deferred: [], collected: [], landed: [],
    };
  }
  const part = partitionOwnerResults(rows, parsed.rules, opts);
  let collected: readonly number[] = [];
  if (part.collect.length) {
    ports.collectResults(part.collect);
    collected = part.collect.map(r => r.pr);
  }
  const landed: OwnerResultTickReport['landed'][number][] = [];
  // 828a typing: one land-batch train per bundle type, in first-appearance order — different types never share a gate.
  const types: string[] = [];
  for (const r of part.ride) if (!types.includes(r.bundleType)) types.push(r.bundleType);
  for (const type of types) {
    const group = part.ride.filter(r => r.bundleType === type);
    const candidates: (LandBatchCandidate & { readonly ready?: boolean })[] =
      group.map(r => ({ number: r.pr, head: r.pr.toString(16).padStart(40, '0'), files: [...r.files] }));
    const res = await runLandBatchTrain(candidates, {
      integrate: ports.integrate,
      gate: ports.gate,
      land: c => ports.land(group.find(g => g.pr === c.number)!),
      ...(ports.observe ? { observe: ports.observe } : {}),
    }, { maxBatch: opts.maxRiders });
    for (const l of res.landed) landed.push({ pr: l.number, landed: l.landed, lane: l.lane });
  }
  return { refused: part.refused, excluded: part.excluded, deferred: part.deferred, collected, landed };
}
