import { isDeepStrictEqual } from 'node:util';
import { extractCommitments } from '../../../commitment/commitment-extract.js';
import {
  compareTurnOutcome,
  type PlanOutcomeStatus,
  type TurnOutcomeCompareResult,
} from '../../../commitment/turn-outcome-shadow.js';
import type { SimWorldScenario } from '../types.js';

interface SyntheticTurn {
  id: string;
  text: string;
  statuses: readonly PlanOutcomeStatus[];
  expected: TurnOutcomeCompareResult;
}

const statusUpdate = 'The checks passed.';
const pledge = 'I will run the tests and report back.';
const turns: readonly SyntheticTurn[] = [
  { id: 'missed', text: statusUpdate, statuses: ['done', 'waiting'], expected: { verdict: 'missed', extracted: 0, open: 1 } },
  { id: 'spurious', text: pledge, statuses: ['done', 'blocked'], expected: { verdict: 'spurious', extracted: 1, open: 0 } },
  { id: 'agree-open', text: pledge, statuses: ['in_progress'], expected: { verdict: 'agree', extracted: 1, open: 1 } },
  { id: 'agree-closed', text: statusUpdate, statuses: ['done'], expected: { verdict: 'agree', extracted: 0, open: 0 } },
  { id: 'no-structure', text: pledge, statuses: [], expected: { verdict: 'no-structure', extracted: 1, open: 0 } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASSIC-DEL-SHIMS-COMMITMENT-2',
  title: 'Canonical turn outcomes match plan state and emit only mismatch metadata',
  async run({ recorder }) {
    const mismatches: { category: string; event: string; data: Record<string, unknown> }[] = [];
    for (const turn of turns) {
      recorder.step(`Compare synthetic turn ${turn.id}`);
      recorder.event('synthetic.turn-ended', { turnId: turn.id, statuses: turn.statuses });
      const outcome = compareTurnOutcome({
        seat: ' op ',
        turnId: turn.id,
        extractedPatterns: extractCommitments(turn.text).map(commitment => commitment.pattern),
        plan: { items: turn.statuses.map((status, index) => ({ id: `item-${index}`, status })) },
      }, {
        emit(category, event, data) {
          mismatches.push({ category, event, data });
          recorder.event(event, data);
        },
      });
      recorder.event('synthetic.turn-verdict', { turnId: turn.id, ...outcome });
      if (!isDeepStrictEqual(outcome, turn.expected)) {
        return { ok: false, diff: `Turn ${turn.id}: expected ${JSON.stringify(turn.expected)}, received ${JSON.stringify(outcome)}` };
      }
    }

    // Exact payloads also catch leakage of reply text or plan item IDs.
    const expectedMismatches = [
      {
        category: 'turn', event: 'turn.outcome-mismatch',
        data: { kind: 'missed', seat: 'OP', turnId: 'missed', pattern: null, extracted: 0, open: 1 },
      },
      {
        category: 'turn', event: 'turn.outcome-mismatch',
        data: { kind: 'spurious', seat: 'OP', turnId: 'spurious', pattern: 'report-after-check', extracted: 1, open: 0 },
      },
    ];
    if (!isDeepStrictEqual(mismatches, expectedMismatches)) {
      return { ok: false, diff: 'Mismatch events differ from the expected metadata' };
    }
    return { ok: true };
  },
}];
