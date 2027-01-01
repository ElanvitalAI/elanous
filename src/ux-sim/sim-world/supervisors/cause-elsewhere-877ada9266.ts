// CAUSE-ELSEWHERE-877ADA9266 — AGENT-PATTERNS-DEBATE-AND-BOARD preserves undecided debate state and member positions
import assert from 'node:assert/strict';
import type { PatternRecord } from '../../../kit/union-spec/run.js';
import { simWorldScenarios as fleetDebateAndBoard } from '../fleet/AGENT-PATTERNS-DEBATE-AND-BOARD.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-877ADA9266',
    title: 'AGENT-PATTERNS-DEBATE-AND-BOARD preserves undecided debate state and member positions',
    async run(ctx) {
      try {
        let debateEvent: { quietTurns?: number; quietPrompts?: string[]; decisionPrompts?: string[]; closing?: string; quietRecord?: PatternRecord } | undefined;
        const result = await fleetDebateAndBoard[0]!.run({
          ...ctx,
          recorder: {
            ...ctx.recorder,
            event(name, data) {
              ctx.recorder.event(name, data);
              if (name === 'debate' && data && typeof data === 'object') {
                debateEvent = data as typeof debateEvent;
              }
            },
          },
        });
        assert.deepEqual(result, { ok: true }, 'E1: AGENT-PATTERNS-DEBATE-AND-BOARD stays green');
        assert.equal(debateEvent?.quietTurns, 4, 'C1: an undecided debate remains four turns rather than being forced done');
        assert.equal(debateEvent?.closing, undefined, 'C1: an undecided debate has no fabricated chair closing');
        assert.equal(debateEvent?.quietRecord?.endReason, 'failed', 'U1: PatternRecord preserves an undecided debate as incomplete');
        assert.equal(debateEvent?.quietRecord?.debate?.reason, 'max-turns', 'U1: PatternRecord retains the undecided debate reason');
        assert.equal(debateEvent?.quietRecord?.attempts.length, 4, 'U1: PatternRecord retains all four undecided attempts');
        assert.match(debateEvent?.quietPrompts?.[0] ?? '', /Your assigned stand is "support A"/u, 'U1: the first member position is preserved');
        assert.match(debateEvent?.quietPrompts?.[1] ?? '', /Your assigned stand is "support B"/u, 'U1: the second member position is preserved');
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'undecided debate and preserved positions check failed');
      }
    },
  },
];
