import { simWorldScenarios as boardScenarios } from './current-board.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-1C4005C99E877856AD9D-PROOF',
  title: 'BOARD-DEVBUMP-FAIL runs and passes on both engines after aligning with hard dev-bump',
  async run(ctx) {
    const target = boardScenarios.find(s => s.id === 'BOARD-DEVBUMP-FAIL');
    if (!target) return simWorldFailure('BOARD-DEVBUMP-FAIL scenario missing', 'missing scenario');
    const out = await target.run(ctx);
    if (!out.ok) return out;
    ctx.recorder.event('recovery.board-devbump-fail', { scenario: 'BOARD-DEVBUMP-FAIL', engine: ctx.engine, seed: ctx.seed });
    return { ok: true };
  },
}];
