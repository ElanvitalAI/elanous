import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { refusalWindow, superviseRefusals, type Row } from '../../../land-graph/train/refusals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const T = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8')).refusals!;
const NOW = Date.parse('2026-12-22T18:00:00Z');
const MIN = 60_000;

/** One GREEN car already on the train, skipped again because it is still in line. */
function inQueue(pr: number, min: number): Row {
  return { at: new Date(NOW - min * MIN).toISOString(), event: 'train.green-intake-skip', pr, head: 'a'.repeat(40), why: 'in-queue' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-0F759371CA807C295B79-1127-PROOF',
  title: 'A car already in the train queue is a wait, never an unclassified refusal',
  async run(ctx) {
    const rows = [48838, 48872, 48873, 49510].flatMap(pr => [inQueue(pr, 40), inQueue(pr, 10)]);
    const window = refusalWindow(rows, NOW - 60 * MIN, NOW, T);
    const supervised = superviseRefusals({
      rows, history: [], t: T, nowMs: NOW, accountable: 'TRAIN-MANAGER', upOf: () => null,
    });
    const counted = window.top.map(c => c.code);
    ctx.recorder.event('in-queue-not-refusal', { total: window.total, codes: counted, acts: supervised.acts.length, waits: window.waits.map(w => w.id) });
    if (window.total !== 0 || counted.includes('in-queue') || supervised.acts.length !== 0)
      return simWorldFailure(JSON.stringify({ total: window.total, counted, acts: supervised.acts.length }),
        'in-queue was counted as a refusal again');
    if (!window.waits.some(w => w.id === 'train-queue' && w.count === 4))
      return simWorldFailure(JSON.stringify(window.waits), 'the same cars were not kept as one train-queue wait');
    return { ok: true };
  },
}];
