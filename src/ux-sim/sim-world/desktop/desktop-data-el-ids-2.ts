import { isDeepStrictEqual } from 'node:util';
import { lintDataElBoard } from '../../../../apps/desktop/src/design/data-el-lint.js';
import { addLinkedStepAndFrame, createDesignBoard, DESIGN_DEVICE_SPECS, validateDesignBoard, type DesignDevice } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../../apps/desktop/src/design/design-store.js';
import type { SimWorldScenario } from '../types.js';

function fixture(device: DesignDevice, dataEl?: string) {
  const board = createDesignBoard({ id: 'layout', projectId: 'design', title: 'Layout', activeDevice: device, themeTokens: {}, components: {}, updatedAt: '2026-12-11T00:00:00Z' });
  return addLinkedStepAndFrame(board, {
    step: { id: 'home', title: 'Home', kind: 'screen', nextStepIds: [] },
    frame: { id: 'layout', title: 'Layout', device, width: DESIGN_DEVICE_SPECS[device].width, height: DESIGN_DEVICE_SPECS[device].height, layers: [
      { id: 'region', kind: 'container', name: 'Region', tokenRefs: {}, ...(dataEl === undefined ? {} : { dataEl }) },
    ] },
  });
}

export const simWorldScenarios = [{
  id: 'DESKTOP-DATA-EL-IDS-2',
  title: 'Desktop entry validates stable data-el IDs',
  async run({ recorder, universeRoot }) {
    const valid = fixture('desktop', 'side.right');
    const invalid = { ...valid, frames: valid.frames.map(frame => ({ ...frame, layers: frame.layers.map(layer => ({ ...layer, dataEl: '' })) })) };
    const checkedValid = validateDesignBoard(valid);
    const checkedInvalid = validateDesignBoard(invalid);
    const missing = lintDataElBoard(fixture('desktop'));
    const web = lintDataElBoard(fixture('web'));
    const store = createDesignStore({ projectRoot: universeRoot });
    let rejection = '';
    try { handleDesignBoardEvent({ type: 'design.board.flow.requested', board: invalid, projectRoot: universeRoot, now: valid.updatedAt }); }
    catch (error) { rejection = error instanceof Error ? error.message : String(error); }
    const absent = store.loadBoard('layout') === null;
    const saved = handleDesignBoardEvent({ type: 'design.board.flow.requested', board: valid, projectRoot: universeRoot, now: valid.updatedAt });
    const observed = {
      valid: checkedValid.ok,
      invalid: checkedInvalid.ok ? [] : checkedInvalid.errors,
      missing: missing.map(({ kind, path }) => ({ kind, path })),
      web,
      rejection,
      absent,
      saved: saved.ok,
      reloaded: store.loadBoard('layout')?.frames[0]?.layers[0]?.dataEl,
    };
    const expected = {
      valid: true,
      invalid: ['board.frames[0].layers[0]: invalid dataEl'],
      missing: [{ kind: 'missing', path: 'frames[layout].layers[0]' }],
      web: [],
      rejection: 'cannot save invalid design board layout: board.frames[0].layers[0]: invalid dataEl',
      absent: true,
      saved: true,
      reloaded: 'side.right',
    };
    recorder.event('desktop.data-el-validation', { observed, expected });
    return isDeepStrictEqual(observed, expected) ? { ok: true } : { ok: false, diff: `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}] satisfies readonly SimWorldScenario[];
