// Partial C1: the design read-back must not truncate or rewrite layer text.
import { createDesignBoard } from '../../../design/design-model.js';
import { applyCanvasOps, describeBoard } from '../../../design/canvas-ops.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-DESIGN-FILLED-FROM-WINDOWS-REST-C1',
  title: 'Design read-back retains complete layer text',
  async run(ctx) {
    const board = createDesignBoard({ id: 'design', projectId: 'sim', title: 'Page', updatedAt: '2026-12-28T00:00:00.000Z' });
    const written = applyCanvasOps(board, [{ op: 'add-frame', id: 'page', title: 'Page', layers: [
      { id: 'value', name: 'Value', text: '1234567890123456789012345678901234567890123456789012345678901234567890\nsecond line' },
      { id: 'existing', name: 'Existing', text: 'Already here' },
    ] }], '2026-12-28T00:00:00.000Z').board;
    const read = describeBoard(written);
    if (!read.includes('«1234567890123456789012345678901234567890123456789012345678901234567890\nsecond line»'))
      return simWorldFailure(read, 'complete layer text was not read back');
    if (!read.includes('«Already here»') || describeBoard(written) !== read)
      return simWorldFailure(read, 'existing text or repeated read changed');
    ctx.recorder.event('design.readback', { checked: 'complete text and existing text' });
    return { ok: true };
  },
}];
