import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createDesignBoard, DESIGN_DEVICE_SPECS } from '../../../../apps/desktop/src/design/design-model.js';
import {
  createDesignStore,
  handleDesignBoardEvent,
  type DesignBoardFlowMutation,
} from '../../../../apps/desktop/src/design/design-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-UNDO-REDO',
  title: 'Design edits retain undo and redo history across project reopen',
  async run(ctx) {
    const projectRoot = join(ctx.universeRoot, 'design-project');
    const boardId = 'canvas';
    const now = '2026-12-12T00:00:00.000Z';
    const event = (mutation: DesignBoardFlowMutation) => handleDesignBoardEvent({
      type: 'design.board.flow.requested', projectRoot, mutation, now,
    }).board;
    const editTarget = { kind: 'edit-layer-style', boardId, frameId: 'frame', layerId: 'button' } as const;
    const board = createDesignBoard({
      id: boardId, projectId: 'project', title: 'Canvas', activeDevice: 'desktop', updatedAt: now,
      frames: [{
        ...DESIGN_DEVICE_SPECS.desktop, id: 'frame', title: 'Frame', stepId: null,
        layers: [{ id: 'button', name: 'Button', kind: 'button', dataEl: 'button', tokenRefs: {}, style: { radius: 4 } }],
      }],
    });
    const store = createDesignStore({ projectRoot });
    store.saveBoard(board);

    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      if (!isDeepStrictEqual(actual, expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const style = (value: typeof board | null) => value?.frames[0]?.layers[0]?.style;
    const path = store.boardPath(boardId);
    const initialBytes = readFileSync(path, 'utf8');
    check('E1 empty undo values', style(event({ kind: 'undo', boardId })), { radius: 4 });
    check('E1 empty undo leaves disk unchanged', readFileSync(path, 'utf8') === initialBytes, true);

    check('first edit', style(event({ ...editTarget, edit: { prop: 'radius', value: 8 } })), { radius: 8 });
    check('second edit', style(event({ ...editTarget, edit: { prop: 'fill', hex: '#336699' } })), { radius: 8, fill: '#336699' });
    check('third edit', style(event({ ...editTarget, edit: { prop: 'radius', value: 16 } })), { radius: 16, fill: '#336699' });
    check('first undo', style(event({ kind: 'undo', boardId })), { radius: 8, fill: '#336699' });
    check('second undo', style(event({ kind: 'undo', boardId })), { radius: 8 });
    check('U1 redo returns to edit two', style(event({ kind: 'redo', boardId })), { radius: 8, fill: '#336699' });

    const reopened = createDesignStore({ projectRoot });
    check('C1 reopened values', style(reopened.loadBoard(boardId)), { radius: 8, fill: '#336699' });
    const move = (kind: 'undo' | 'redo') => reopened.applyFlowEvent({
      type: 'design.board.flow.requested', mutation: { kind, boardId },
    }).board;
    check('C1 reopened undo', style(move('undo')), { radius: 8 });
    check('C1 reopened redo to edit two', style(move('redo')), { radius: 8, fill: '#336699' });
    check('C1 reopened redo to edit three', style(move('redo')), { radius: 16, fill: '#336699' });

    ctx.recorder.event('design.undo-redo.literal-check', { failures });
    return failures.length > 0
      ? { ok: false, reason: 'Design history contract failed', diff: failures.join(' | ') }
      : { ok: true };
  },
}];
