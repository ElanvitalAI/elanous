// CAUSE-ELSEWHERE-3251E8165B — a release board opens as the drawing it is: one place for its tools, no bar above it.
import { boardPage } from '../design/board-page.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-3251E8165B',
  title: 'Release boards open as the drawing, without a second bar of tools',
  async run(ctx) {
    const drawing = await boardPage('excalidraw', false), board = await boardPage('board', false), looking = await boardPage('board', true);
    const checks: readonly [string, boolean][] = [
      ['a drawing opens', drawing.includes('design.docs.excalidraw')],
      ['a board opens as the drawing', board === drawing],
      ['no bar of tools above a board', !board.includes('role="toolbar"')],
      ['the same on a look-only link', looking === drawing],
    ];
    const failed = checks.filter(([, ok]) => !ok);
    for (const [name, ok] of checks) ctx.recorder.event('cause-elsewhere.3251e8165b', { name, ok });
    return failed.length ? simWorldFailure(failed.map(([name]) => name).join(', '), failed[0]![0]) : { ok: true };
  },
}];
