// Proof for the repaired source PR #67316: the product registry opens boards, drawings and Office files.
import { VIEWERS, viewerFor } from '../../../../apps/pwa/src/components/design/docs/viewers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as boardProof } from './cause-elsewhere-3251e8165b.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-67316-PROOF',
  title: 'The registry opens boards as drawings and keeps the Office viewers',
  async run(ctx) {
    const boardOutcome = await boardProof[0]!.run(ctx);
    if (!boardOutcome.ok) return boardOutcome;
    const board = viewerFor('board');
    const word = viewerFor('word');
    const slides = viewerFor('slides');
    const hangul = viewerFor('hangul');
    const checks: readonly [string, boolean][] = [
      ['board viewer is registered', VIEWERS.board !== undefined && board === VIEWERS.board],
      ['word viewer is registered', VIEWERS.word !== undefined && word === VIEWERS.word],
      ['slides viewer is registered', VIEWERS.slides !== undefined && slides === VIEWERS.slides],
      ['hangul viewer is registered', VIEWERS.hangul !== undefined && hangul === VIEWERS.hangul],
    ];
    const failed = checks.filter(([, ok]) => !ok);
    for (const [name, ok] of checks) ctx.recorder.event('goal-land-repair.67316', { name, ok });
    return failed.length ? simWorldFailure(failed.map(([name]) => name).join(', '), failed[0]![0]) : { ok: true };
  },
}];
