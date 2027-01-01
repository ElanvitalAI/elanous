// CAUSE-ELSEWHERE-877ADA9266-2 — Undecided debate remains incomplete and preserves both positions
import assert from 'node:assert/strict';
import type { PatternRecord } from '../../../kit/union-spec/run.js';
import { simWorldScenarios as fleetDebateAndBoard } from '../fleet/AGENT-PATTERNS-DEBATE-AND-BOARD.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type DebateEvent = {
  quietTurns?: number;
  quietPrompts?: string[];
  closing?: string;
  quietRecord?: PatternRecord;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-877ADA9266-2',
    title: 'Undecided debate remains incomplete and preserves both positions',
    async run(ctx) {
      try {
        let debateEvent: DebateEvent | undefined;
        const result = await fleetDebateAndBoard[0]!.run({
          ...ctx,
          recorder: {
            ...ctx.recorder,
            event(name, data) {
              ctx.recorder.event(name, data);
              if (name === 'debate' && data && typeof data === 'object') debateEvent = data as DebateEvent;
            },
          },
        });
        assert.deepEqual(result, { ok: true }, 'E1: AGENT-PATTERNS-DEBATE-AND-BOARD stays green');
        // source: src/ux-sim/sim-world/fleet/AGENT-PATTERNS-DEBATE-AND-BOARD.ts
        assert.equal(debateEvent?.quietTurns, 4, 'C1: an undecided debate is not forced to complete');
        assert.equal(debateEvent?.closing, undefined, 'C1: an undecided debate has no fabricated closing');
        assert.equal(debateEvent?.quietRecord?.endReason, 'failed', 'C1: the immutable record marks an undecided debate incomplete');
        assert.equal(debateEvent?.quietRecord?.debate?.reason, 'max-turns', 'U1: the immutable record retains the undecided reason');
        assert.equal(debateEvent?.quietRecord?.attempts.length, 4, 'U1: all undecided attempts remain in the immutable record');
        assert.match(debateEvent?.quietPrompts?.[0] ?? '', /Your assigned stand is "support A"/u, 'U1: the first preserved position reaches its member');
        assert.match(debateEvent?.quietPrompts?.[1] ?? '', /Your assigned stand is "support B"/u, 'U1: the second preserved position reaches its member');
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'undecided debate and preserved positions check failed');
      }
    },
  },
];
