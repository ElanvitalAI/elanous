// SIM-WORLD supervisors · ELAN-MEMORY-RECALL-FIRST (ELAN-HEMATO-IMMUNE §4.2 ② 인지 — «첫 단계는 언제나 기억 조회»).
// The recognition step looks up the immune memory ledger before the helper-T ladder. This scene drives the REAL
// recall door (`recallForSignature` in kit/immune/memory-ledger.ts) over a ledger file written by the REAL `recordMemory`
// in a fresh universe root, with the SHIPPED memory policy (graphs/policies/immune.yaml):
//   R1 re-infection — a verified success, then the same signature on a new target → hit · grade auto · evidence
//      (row key · success rate · last success)
//   R2 mutation     — same zone and antigen, a different cause → partial (the stored recipe is a candidate only)
//   R3 miss         — an empty ledger and another zone → miss (primary response · the ladder from the top)
//   R4 outside the done-when — rows that must never answer a recall: b-memory / treg-rule / hitl-answer under the same key,
//      a T-memory with only failures, a memory idle past idle_dormant_d, and the same antigen and cause in another zone → miss
// Expected values are literals or come from how the world was built (the YAML read as data · not from product code).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { recallForSignature, recordMemory, reinforce, rememberTreatment, type MemorySeed } from '../../../kit/immune/memory-ledger.js';
import type { AntigenSignature } from '../../../kit/immune/types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1_000;
const SHA = 'abcdabcdabcdabcdabcdabcdabcdabcdabcdabcd';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const iso = (ms: number): string => new Date(ms).toISOString();

export interface RecallRow { readonly step: string; readonly kind: string; readonly key?: string; readonly grade?: string }

/** The shipped dormancy window, read as data so the scene does not trust the product parser for its expectation. */
function shippedDormantDays(): number {
  const yaml = readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/immune.yaml'), 'utf8');
  const days = (parse(yaml) as { memory?: { idle_dormant_d?: unknown } }).memory?.idle_dormant_d;
  if (typeof days !== 'number' || !(days > 0)) throw new Error('immune.yaml memory.idle_dormant_d missing');
  return days;
}

export function runRecallFirst(root: string): { rows: RecallRow[]; error?: string } {
  const rows: RecallRow[] = [];
  const look = (step: string, sig: AntigenSignature, now = NOW): RecallRow => {
    const r = recallForSignature(sig, root, now);
    const row: RecallRow = r.kind === 'miss' ? { step, kind: 'miss' } : { step, kind: r.kind, key: r.row.key, grade: r.row.body.grade };
    rows.push(row);
    return row;
  };
  const sig: AntigenSignature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: 'car-17' };
  const key = 'queue:car-left-queue:unloaded';
  const seed: MemorySeed = { signature: sig, reason: 'car left the queue without a landing receipt', treatment: { action: 'requeue', target: 'car-17', undo: 'drop-row' }, simReplaySha: SHA };

  // R3 first: nothing remembered yet → primary response.
  if (look('R3-empty', sig).kind !== 'miss') return { rows, error: 'empty ledger answered a recall' };

  recordMemory(rememberTreatment(seed, { at: iso(NOW - DAY), eventId: 'requeue-17', result: 'success' }), root);

  // R1 re-infection on a new target → secondary response with evidence.
  const r1 = look('R1-reinfection', { ...sig, target: 'car-21' });
  if (r1.kind !== 'hit' || r1.key !== key || r1.grade !== 'auto') return { rows, error: `re-infection ${JSON.stringify(r1)}` };
  const hit = recallForSignature({ ...sig, target: 'car-21' }, root, NOW);
  if (hit.kind !== 'hit' || hit.row.body.successRate !== 1 || hit.row.body.lastSuccess !== iso(NOW - DAY)) {
    return { rows, error: 'hit lacks evidence (success rate · last success)' };
  }

  // R2 mutation → partial, carrying the stored recipe as a candidate.
  const r2 = look('R2-mutation', { ...sig, cause: 'serve-restart', target: 'car-30' });
  if (r2.kind !== 'partial' || r2.key !== key) return { rows, error: `mutation ${JSON.stringify(r2)}` };

  // R3 another zone → miss.
  if (look('R3-other-zone', { ...sig, zone: 'host' }).kind !== 'miss') return { rows, error: 'another zone answered a recall' };

  // R4 inputs outside the done-when never answer a recall.
  const outside: AntigenSignature = { zone: 'ledger', antigen: 'ghost-lease', cause: 'draining', target: 'ghost-lease-3' };
  const outsideKey = 'ledger:ghost-lease:draining';
  for (const kind of ['b-memory', 'treg-rule', 'hitl-answer'] as const) recordMemory({ kind, key: outsideKey, at: iso(NOW - DAY), body: { signature: outside } }, root);
  if (look('R4-non-t-memory', outside).kind !== 'miss') return { rows, error: 'a non-T-memory row answered a recall' };

  const failedSig: AntigenSignature = { zone: 'spot', antigen: 'stale-batch', cause: 'placed', target: 'b-1' };
  recordMemory(reinforce('spot:stale-batch:placed', { at: iso(NOW - DAY), eventId: 'fail-1', result: 'failure' }, { action: 'release-lock', target: 'b-1', undo: 'relock' }), root);
  if (look('R4-failure-only', failedSig).kind !== 'miss') return { rows, error: 'a failure-only memory answered a recall' };

  const dormantDays = shippedDormantDays();
  const oldSig: AntigenSignature = { zone: 'loop', antigen: 'old-tick', cause: 'stale-build', target: 'review' };
  recordMemory(rememberTreatment({ ...seed, signature: oldSig, treatment: { action: 'end-tick', target: 'review', undo: 'none' } },
    { at: iso(NOW - (dormantDays + 1) * DAY), eventId: 'tick-1', result: 'success' }), root);
  if (look('R4-dormant', oldSig).kind !== 'miss') return { rows, error: `a memory idle past ${dormantDays}d answered a recall` };
  // Control: the same memory inside the window is still a hit, so the miss above is dormancy and not a bad row.
  if (look('R4-dormant-control', oldSig, NOW - 2 * DAY).kind !== 'hit') return { rows, error: 'the dormant control did not hit inside the window' };

  if (look('R4-same-cause-other-zone', { ...sig, zone: 'receipt' }).kind !== 'miss') return { rows, error: 'a matching cause in another zone answered a recall' };
  return { rows };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-MEMORY-RECALL-FIRST',
  title: 'recognition looks up immune memory first — re-infection hit · mutation partial · miss · outside inputs never answer',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const root = join(ctx.universeRoot, 'elan-memory-recall-first');
    const { rows, error } = runRecallFirst(root);
    ctx.recorder.event('elan-memory-recall-first', { rows });
    return error ? fail('ELAN-MEMORY-RECALL-FIRST', error) : { ok: true };
  },
}];
