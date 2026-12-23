import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { refusalWindow, superviseRefusals, type Row } from '../../../land-graph/train/refusals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const T = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8')).refusals!;
const NOW = Date.parse('2026-12-23T08:00:00Z');
const MIN = 60_000;

/** An intake-skip envelope emitted when queued PRs are already merged or closed on GitHub. */
function intakeSkip(min: number, skipped: readonly { pr: number; why: string }[]): Row {
  return { at: new Date(NOW - min * MIN).toISOString(), event: 'train.intake-skip', skipped };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-796EE5FD597F26AFE0F9-689-PROOF',
  title: 'Already-merged or closed PRs in train.intake-skip are not unclassified refusals',
  async run(ctx) {
    const mergedPrs = [43317, 48921, 49043, 49278, 49444];
    const rows: Row[] = [50, 40, 30, 20, 10].map(min =>
      intakeSkip(min, [
        ...mergedPrs.map(pr => ({ pr, why: 'state MERGED' })),
        { pr: 49500, why: 'state CLOSED' },
      ]),
    );
    const window = refusalWindow(rows, NOW - 60 * MIN, NOW, T);
    const supervised = superviseRefusals({
      rows, history: [], t: T, nowMs: NOW, accountable: 'TRAIN-MANAGER', upOf: () => null,
    });
    const codes = window.top.map(c => c.code);
    ctx.recorder.event('intake-skip-merged-not-refusal', {
      total: window.total,
      codes,
      acts: supervised.acts.map(a => ({ act: a.act, code: a.code, category: a.category })),
    });
    if (window.total !== 0 || codes.includes('train.intake-skip') || supervised.acts.length !== 0) {
      return simWorldFailure(
        JSON.stringify({ total: window.total, codes, acts: supervised.acts.length }),
        'train.intake-skip with state MERGED/CLOSED was counted as an unclassified refusal',
      );
    }
    return { ok: true };
  },
}];
