import { lintDataElBoard } from '../../../../apps/desktop/src/design/data-el-lint.js';
import {
  addLinkedStepAndFrame,
  createDesignBoard,
  DESIGN_DEVICE_SPECS,
  type DesignDevice,
  type DesignLayer,
} from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../../apps/desktop/src/design/design-store.js';
import type { SimWorldScenario } from '../types.js';

function fixture(device: DesignDevice, regionId?: string) {
  const layers: DesignLayer[] = [{
    id: 'region', kind: 'container', name: 'Right panel', tokenRefs: {},
    dataEl: regionId,
    children: [
      { id: 'browser', kind: 'component', name: 'Browser', tokenRefs: {}, dataEl: 'side.right.browser' },
      { id: 'caption', kind: 'text', name: 'Caption', tokenRefs: {} },
    ],
  }];
  const board = createDesignBoard({
    id: 'desktop-layout', projectId: 'design', title: 'Layout', activeDevice: device,
    themeTokens: {}, components: {}, updatedAt: '2026-12-11T00:00:00Z',
  });
  const { width, height } = DESIGN_DEVICE_SPECS[device];
  return addLinkedStepAndFrame(board, {
    step: { id: 'home', title: 'Home', kind: 'screen', nextStepIds: [] },
    frame: { id: 'layout', title: 'Layout', device, width, height, layers },
  });
}

export const simWorldScenarios = [{
  id: 'DESKTOP-DATA-EL-IDS',
  title: 'Desktop design lint requires stable IDs on regions and components',
  async run({ recorder, universeRoot }) {
    const missing = lintDataElBoard(fixture('desktop'));
    const duplicate = lintDataElBoard(fixture('desktop', 'side.right.browser'));
    const named = lintDataElBoard(fixture('desktop', 'side.right'));
    const web = lintDataElBoard(fixture('web'));
    recorder.event('desktop.data-el-lint', { missing, duplicate, named, web });
    if (missing.length !== 1 || missing[0]?.kind !== 'missing' || missing[0].path !== 'frames[layout].layers[0]') {
      return { ok: false, diff: `Expected a missing ID on the desktop region, got ${JSON.stringify(missing)}` };
    }
    if (duplicate.length !== 1 || duplicate[0]?.kind !== 'duplicate' || duplicate[0].dataEl !== 'side.right.browser') {
      return { ok: false, diff: `Expected a duplicate ID on the desktop component, got ${JSON.stringify(duplicate)}` };
    }
    if (named.length || web.length) {
      return { ok: false, diff: `Expected both named desktop and unnamed web regions to pass, got ${JSON.stringify({ named, web })}` };
    }
    const submit = (board: ReturnType<typeof fixture>) => handleDesignBoardEvent({
      type: 'design.board.flow.requested', board, projectRoot: universeRoot, now: board.updatedAt,
    });
    let rejection: string | undefined;
    try {
      submit(fixture('desktop'));
    } catch (error) {
      rejection = error instanceof Error ? error.message : String(error);
    }
    const store = createDesignStore({ projectRoot: universeRoot });
    recorder.event('desktop.data-el-save', { rejection });
    if (!rejection?.includes('frames[layout].layers[0]: layer (kind=container) is missing data-el')
      || store.loadBoard('desktop-layout') !== null) {
      return { ok: false, diff: `Expected the unnamed desktop region to be rejected before writing; got ${rejection}` };
    }
    submit(fixture('web'));
    submit(fixture('desktop', 'side.right'));
    const region = store.loadBoard('desktop-layout')?.frames[0]?.layers[0];
    if (region?.dataEl !== 'side.right' || region.children?.[0]?.dataEl !== 'side.right.browser') {
      return { ok: false, diff: `Expected the explicit region and component IDs to survive save and reload; got ${JSON.stringify(region)}` };
    }
    return { ok: true };
  },
}] satisfies readonly SimWorldScenario[];
