import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { refusalWindow, superviseRefusals, type Row } from '../../../land-graph/train/refusals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const T = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8')).refusals!;
const NOW = Date.parse('2026-12-23T13:00:00Z');
const MIN = 60_000;

/** An intake-skip envelope whose cars carry the queue's hold code («held») — the 12-23 shape of the held flood. */
function intakeSkip(min: number, skipped: readonly { pr: number; reason?: string; why: string }[]): Row {
  return { at: new Date(NOW - min * MIN).toISOString(), event: 'train.intake-skip', skipped };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-903BC685F2F958039A42-3462-PROOF',
  title: 'An intentional OP hold («held») is a wait at a door, not an unclassified refusal',
  async run(ctx) {
    // the 12 real held PRs from the 3462 record (hold by OP · sec-review-hold), re-swept 5× in the hour
    const heldPrs = [50531, 50574, 50604, 50614, 50672, 50869, 50976, 51164, 51272, 51494, 51751, 52083];
    const rows: Row[] = [50, 40, 30, 20, 10].map(min => intakeSkip(min, [
      ...heldPrs.map(pr => ({ pr, reason: 'held', why: 'hold by OP: moved off the hand lane (DIRECTOR 18:04) · sec-review-hold: land-hold: out of the bundle' })),
    ]));
    // the same ledger still carries a real refusal, so the wait rule cannot swallow the table
    rows.push(...[45, 25].map(min => ({
      at: new Date(NOW - min * MIN).toISOString(), event: 'refused', pr: 52500,
      cls: 'tsc-timeout', why: 'STOP tsc-preflight rc=2 · reason=memory-short',
    })));
    const window = refusalWindow(rows, NOW - 60 * MIN, NOW, T);
    const supervised = superviseRefusals({
      rows, history: [], t: T, nowMs: NOW, accountable: 'TRAIN-MANAGER', upOf: () => null,
    });
    const codes = window.top.map(c => c.code);
    const opHold = window.waits.find(w => w.id === 'op-hold');
    ctx.recorder.event('held-is-wait-not-refusal', {
      total: window.total,
      codes,
      acts: supervised.acts.map(a => ({ act: a.act, code: a.code, category: a.category })),
      opHold: opHold ? { id: opHold.id, owner: opHold.owner, count: opHold.count, oldestPr: opHold.oldest.pr } : null,
    });
    if (
      window.total !== 2 ||
      codes.join(',') !== 'tsc-timeout:memory-short' ||
      codes.includes('held') ||
      supervised.acts.length !== 0 ||
      supervised.acts.some(a => a.category === 'unclassified-refusal') ||
      !opHold || opHold.owner !== 'OP' || opHold.count !== 12
    ) {
      return simWorldFailure(
        JSON.stringify({ total: window.total, codes, acts: supervised.acts.length, opHold: opHold ?? null }),
        'the intentional hold «held» was counted as an unclassified refusal instead of an op-hold wait',
      );
    }
    return { ok: true };
  },
}];
