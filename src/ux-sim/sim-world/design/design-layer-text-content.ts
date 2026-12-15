import { join } from 'node:path';
import { createDesignBoard, DESIGN_LAYER_TEXT_MAX, parseDesignBoardJson, serializeDesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { applyLayerStyleEdit, parseLayerStyleInput } from '../../../../apps/desktop/src/design/layer-style-edit.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LAYER-TEXT-CONTENT',
  title: 'Layer text edit and persistence',
  run: async (ctx) => {
    const board = createDesignBoard({ id: 'board', projectId: 'project', title: 'Board', frames: [{
      id: 'frame', title: 'Frame', stepId: null, device: 'mobile', width: 390, height: 844,
      layers: [{ id: 'button', name: 'Internal name', kind: 'button', tokenRefs: {} }],
    }] });
    const old = parseDesignBoardJson(serializeDesignBoard(board));
    const edit = parseLayerStyleInput(board, 'text', '가입하기');
    if (!edit.ok) return { ok: false as const, diff: edit.reason, reason: edit.reason };
    const result = applyLayerStyleEdit(board, 'frame', 'button', edit.value);
    if (!result.ok) return { ok: false as const, diff: result.reason, reason: result.reason };
    const store = createDesignStore({ projectRoot: join(ctx.universeRoot, 'project') });
    store.saveBoard(result.value);
    const reopened = store.loadBoard(board.id);
    const layer = reopened?.frames[0]?.layers[0];
    const rejected = parseLayerStyleInput(board, 'text', 'x'.repeat(DESIGN_LAYER_TEXT_MAX + 1));
    const ok = old.ok && old.board.frames[0]?.layers[0]?.text === undefined && layer?.text === '가입하기' && layer.name === 'Internal name' && !rejected.ok && !rejected.reason.includes('\n');
    ctx.recorder.event('design.layer-text', { ok });
    return ok ? { ok: true as const } : { ok: false as const, diff: 'text round trip failed', reason: 'text round trip failed' };
  },
}];
