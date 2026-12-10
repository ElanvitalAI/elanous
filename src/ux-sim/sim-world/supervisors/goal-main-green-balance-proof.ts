// GOAL-MAIN-GREEN-BALANCE-PROOF — the parent contract scene.
// The registered handler already detects the four baseline reds and keeps an outside input.
// This scene is the id the parent cell's contract names (supervisors/GOAL-MAIN-GREEN-BALANCE-PROOF).

import type { SimWorldScenario } from '../types.js';
import {
  OUTSIDE_INPUT,
  TODAY_BASELINE_REDS,
  balanceBaseline,
  isBaselineRed,
} from './main-green-balance.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-GREEN-BALANCE-PROOF',
  title: '기준선 빨강 4종을 감지·좁히고 조건 밖 입력은 그대로 둔다',
  async run(ctx) {
    const replay = balanceBaseline([...TODAY_BASELINE_REDS, OUTSIDE_INPUT]);
    const kinds = replay.reds.map((row) => row.kind);
    const detected = kinds.length === 4
      && kinds.every((kind) => isBaselineRed(kind))
      && new Set(kinds).size === 4
      && replay.reds.every((row) => row.detected && row.narrowedTo.length > 0);
    const outside = replay.kept.find((row) => row.id === OUTSIDE_INPUT.id);
    const held = outside?.kept === true && outside.detected === false && outside.narrowedTo.length === 0;
    ctx.recorder.event('goal-main-green-balance-proof', {
      reds: replay.reds.length,
      kinds,
      outside: outside ?? null,
    });
    if (detected && held) return { ok: true };
    return {
      ok: false,
      reason: 'baseline-red-unbalanced',
      diff: `reds=${replay.reds.length} held=${held}`,
    };
  },
}];
