import { security4Hits } from '../judge-butler/done-when.js';
import { scorePostLandReview, securityClassesOf } from './post-land-security-fu.js';
import { bindingOf } from './pr-binding.js';
import { bindsCell } from './cell-link.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import type { LedgerRow, PrInfo } from './land-graph.js';

/** A bounded, fair catch-up pass. Durable marks allow a crash or a failed write to retry. */
export async function runSettlementPass(input: {
  rows: readonly Pick<LedgerRow, 'pr' | 'head' | 'event' | 'mode' | 'why'>[];
  limit: number; overBudget: () => boolean;
  board: () => { version: string; items?: ReadonlyMap<string, ChecklistItem> } | null;
  landed: (pr: number) => Promise<PrInfo | null>;
  review: (pr: number, head: string) => { securityFindings?: readonly string[]; diffRead?: SettlementFacts['diffRead'] } | null;
  weights: Readonly<Record<string, number>>;
  write: (version: string, expected: ChecklistItem, contract: GoalContract, reason: string) => void;
  mark: (pr: number, head: string, event: 'post-land-settlement-attempt' | 'post-land-settlement-done') => void;
  record: (message: string) => void;
}): Promise<void> {
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.overBudget()) return;
  const scored = new Set<string>(), done = new Set<string>(), lastAttempt = new Map<string, number>();
  const candidates = new Map<string, { pr: number; head: string }>();
  for (const [index, row] of input.rows.entries()) {
    if (row.mode !== 'live') continue;
    const key = `${row.pr}@${row.head}`;
    if (row.event === 'post-land-reviewed' && !(row.why ?? '').startsWith('overdue')) scored.add(key);
    if (row.event === 'post-land-settlement-done') done.add(key);
    if (row.event === 'post-land-settlement-attempt') lastAttempt.set(key, index);
    if (row.event === 'landed' || row.event === 'post-land-review-recovered') candidates.set(key, row);
  }
  const pending = [...candidates.entries()].filter(([key]) => scored.has(key) && !done.has(key))
    .sort(([a], [b]) => (lastAttempt.get(a) ?? -1) - (lastAttempt.get(b) ?? -1));
  if (!pending.length || input.overBudget()) return;
  let board: ReturnType<typeof input.board>;
  try { board = input.board(); } catch (error) { input.record(`post-land security settlement board unreadable · ${String(error)}`); return; }
  if (!board?.items || input.overBudget()) return;
  let remaining = input.limit;
  for (const [, candidate] of pending.slice(0, input.limit)) {
    if (input.overBudget() || remaining <= 0) break;
    input.mark(candidate.pr, candidate.head, 'post-land-settlement-attempt');
    try {
      const pr = await input.landed(candidate.pr);
      if (input.overBudget()) break;
      if (!pr || pr.state !== 'MERGED' || pr.head !== candidate.head) continue;
      const review = input.review(pr.number, pr.head);
      if (!review || !review.securityFindings) continue;
      const facts: SettlementFacts = { pr: pr.number, head: pr.head, landed: true, files: pr.files ?? null,
        findings: review.securityFindings, diffRead: review.diffRead ?? null };
      if (!postLandSettlement(facts, input.weights) || input.overBudget()) continue;
      const result = settlePostLandCells({ pr, facts, weights: input.weights, version: board.version,
        cells: [...board.items.values()], limit: remaining, write: input.write, shouldStop: input.overBudget });
      remaining -= result.written.length;
      for (const error of result.errors) input.record(`post-land security settlement failed · #${pr.number} · ${error}`);
      // When the write cap was reached, there may be more bound cells to settle next tick.
      if (!result.errors.length && remaining > 0 && !input.overBudget()) input.mark(pr.number, pr.head, 'post-land-settlement-done');
    } catch (error) { input.record(`post-land security settlement unreadable · #${candidate.pr} · ${String(error)}`); }
  }
}

/** Facts from a landed PR and a scorer receipt. Missing facts are not a clean result. */
export interface SettlementFacts {
  pr: number;
  head: string;
  landed: boolean;
  files: readonly string[] | null;
  findings: readonly string[] | null;
  /** Identity of the diff whose changed lines were actually read by the scorer. */
  diffRead: { pr: number; head: string; diff: string } | null;
}

const CONTRACT_CLASS: Readonly<Record<string, 'authz' | 'secret' | 'exec-approval' | 'data-loss'>> = {
  auth: 'authz', secret: 'secret', 'remote-exec': 'exec-approval', destroy: 'data-loss',
};

/**
 * Plan only: does not write the board. Unknown or unclassified findings never
 * become `none`. Callers must bind the cell and use the checklist amend door.
 */
export function postLandSettlement(facts: SettlementFacts, weights: Readonly<Record<string, number>>):
  { security4: 'none' | 'authz' | 'secret' | 'exec-approval' | 'data-loss'; reason: string } | null {
  if (!facts.landed || !facts.head || !facts.files || !facts.findings) return null;
  const hits = security4Hits(facts.files);
  const signals = [...new Set([...hits, ...facts.findings])];
  const classes = securityClassesOf(signals);
  // A finding the scorer cannot classify must not be silently discarded.
  if (signals.some(signal => securityClassesOf([signal]).length === 0)) return null;
  const score = scorePostLandReview({ securityFindings: signals }, weights);
  const cls = classes.sort((a, b) => (weights[b] ?? 0) - (weights[a] ?? 0) || a.localeCompare(b))[0];
  if (cls) {
    const security4 = CONTRACT_CLASS[cls];
    if (!security4) return null;
    return { security4, reason: `post-land scorer of #${facts.pr}@${facts.head}: security-4 ${cls}, score ${score}` };
  }
  const receipt = facts.diffRead;
  if (!receipt || receipt.pr !== facts.pr || receipt.head !== facts.head || !receipt.diff.trim()) return null;
  return { security4: 'none', reason: `post-land scorer read the diff of #${facts.pr}@${facts.head}: no security-4 path, no finding, score ${score}` };
}

/** Apply a scored land to bound, wholly unknown contracts, using the snapshot-checked contract door. */
export function settlePostLandCells(input: {
  pr: PrInfo; facts: SettlementFacts; weights: Readonly<Record<string, number>>;
  version: string; cells: readonly ChecklistItem[]; limit: number; shouldStop?: () => boolean;
  write: (version: string, expected: ChecklistItem, contract: GoalContract, reason: string) => void;
}): { written: string[]; errors: string[] } {
  const out: { written: string[]; errors: string[] } = { written: [], errors: [] };
  const { pr, facts } = input;
  if (pr.state !== 'MERGED' || pr.number !== facts.pr || pr.head !== facts.head || !Number.isInteger(input.limit) || input.limit < 1) return out;
  const result = postLandSettlement(facts, input.weights);
  if (!result) return out;
  const binding = bindingOf(pr.number, { body: pr.body, title: pr.title, headRef: pr.headRef }, { cells: input.cells });
  if (!binding) return out;
  for (const cell of input.cells) {
    if (out.written.length >= input.limit || input.shouldStop?.()) break;
    const contract = cell.contract;
    const rows = contract?.core.filter(row => row.id !== 'C0') ?? [];
    if (!contract || !rows.length || !rows.every(row => row.security4 === 'unknown') || !bindsCell(binding, cell.id).ok) continue;
    const next: GoalContract = { ...contract, core: contract.core.map(row => row.id === 'C0' ? row : ({ ...row, security4: result.security4 })) };
    try { input.write(input.version, cell, next, result.reason); out.written.push(cell.id); }
    catch (e) { out.errors.push(`${cell.id}: ${String(e)}`); }
  }
  return out;
}
