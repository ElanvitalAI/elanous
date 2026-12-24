import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createDesignBoard, DESIGN_DEVICE_SPECS } from '../../../design/design-model.js';
import { createDesignStore, handleDesignBoardEvent, type DesignBoardFlowMutation } from '../../../design/design-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-UNDO-RESTORES-OLD-BOARD',
  title: 'Undo restores a legacy desktop board after switching to mobile',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, promise: string, actual: unknown, expected: unknown) => {
      if (!isDeepStrictEqual(actual, expected)) failures.push(`${part} ${promise}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}.`);
    };
    const now = '2026-12-24T00:00:00.000Z';
    const legacy = createDesignBoard({ id: 'old', projectId: 'project', title: 'Old desktop', activeDevice: 'desktop', updatedAt: now,
      frames: [{ ...DESIGN_DEVICE_SPECS.desktop, id: 'frame', title: 'Frame', stepId: null,
        layers: [{ id: 'button', name: 'Button', kind: 'button', tokenRefs: {} }] }] });
    const setup = (part: string) => {
      const projectRoot = join(ctx.universeRoot, part);
      const store = createDesignStore({ projectRoot });
      mkdirSync(store.boardsDir, { recursive: true });
      writeFileSync(store.boardPath('old'), JSON.stringify(legacy));
      const event = (mutation: DesignBoardFlowMutation) => handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, mutation, now });
      return { projectRoot, store, event };
    };
    const exercise = (part: 'C1' | 'U1') => {
      try {
        const { projectRoot, store, event } = setup(part);
        check(part, 'legacy desktop file is readable', store.loadBoard('old'), legacy);
        const mobile = event({ kind: 'switch-device', boardId: 'old', device: 'mobile' });
        check(part, 'shipped event switches the frame to mobile', [mobile.ok, mobile.board.activeDevice, mobile.board.frames[0]?.device], [true, 'mobile', 'mobile']);
        const undo = event({ kind: 'undo', boardId: 'old' });
        check(part, 'undo restores the legacy desktop', [undo.ok, undo.board], [true, legacy]);
        check(part, 'reopening retains the restored desktop', createDesignStore({ projectRoot }).loadBoard('old'), legacy);
      } catch (error) {
        failures.push(`${part} undo restores the legacy desktop: expected restored board, observed ${JSON.stringify(error instanceof Error ? error.message : String(error))}.`);
      }
    };
    exercise('C1');
    exercise('U1');
    try {
      const { store, event } = setup('E1');
      const before = readFileSync(store.boardPath('old'), 'utf8');
      let message = '';
      try { event({ kind: 'save-board', board: { ...legacy, title: 'New edit' } }); }
      catch (error) { message = error instanceof Error ? error.message : String(error); }
      check('E1', 'new desktop edit without data-el is refused', message.includes('missing data-el'), true);
      check('E1', 'refused edit leaves the file unchanged', readFileSync(store.boardPath('old'), 'utf8'), before);
    } catch (error) {
      failures.push(`E1 edit refusal is checked: expected refusal and unchanged file, observed ${JSON.stringify(error instanceof Error ? error.message : String(error))}.`);
    }
    ctx.recorder.event('design.legacy-undo', { failures });
    const reason = failures.join('\u2028');
    return failures.length ? { ok: false, reason, diff: reason } : { ok: true };
  },
}];
