import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { refusalWindow, superviseRefusals, type Row } from '../../../land-graph/train/refusals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const T = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8')).refusals!;
const NOW = Date.parse('2026-12-23T13:30:00Z');
const MIN = 60_000;

/** The 3358 snapshot's hold sweep: the 12 held PRs re-swept in the hour (22×/21PR shape). */
function intakeSkip(min: number, skipped: readonly { pr: number; reason?: string; why: string }[]): Row {
  return { at: new Date(NOW - min * MIN).toISOString(), event: 'train.intake-skip', skipped };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-BDEFCBEFD62FCE25FA82-3358-PROOF',
  title: 'A repeat of the 3358 held sweep is a wait at the op-hold door, not an unclassified refusal',
  async run(ctx) {
    // the 12 real held PRs from the 3358 record (hold by OP · sec-review-hold: until a43d review), re-swept 5× in the hour
    const heldPrs = [44202, 46031, 48888, 50052, 50531, 50604, 50655, 50712, 50714, 50879, 50895, 50945];
    const rows: Row[] = [50, 40, 30, 20, 10].map(min => intakeSkip(min, [
      ...heldPrs.map(pr => ({ pr, reason: 'held', why: 'hold by OP: 손 줄에서 옮김(12-23 · DIRECTOR) · sec-review-hold: land-hold: until a43d review on current head (req)' })),
    ]));
    // a genuine refusal still lands in the same window — the wait rule must not swallow the table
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
    ctx.recorder.event('held-repeat-pinned-as-wait', {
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
        'the repeated held sweep was classified as an unclassified refusal instead of an op-hold wait',
      );
    }
    return { ok: true };
  },
}];
