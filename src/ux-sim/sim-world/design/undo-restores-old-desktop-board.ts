import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createDesignBoard, DESIGN_DEVICE_SPECS } from '../../../design/design-model.js';
import { createDesignStore, handleDesignBoardEvent, type DesignBoardFlowMutation } from '../../../design/design-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-RESTORES-OLD-DESKTOP-BOARD',
  title: 'Undo restores a previously readable desktop board without data-el',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, label: string, actual: unknown, expected: unknown) => {
      if (!isDeepStrictEqual(actual, expected)) failures.push(`${part} ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    const now = '2026-12-24T00:00:00.000Z';
    const legacy = createDesignBoard({ id: 'old', projectId: 'project', title: 'Old desktop', activeDevice: 'desktop', updatedAt: now,
      frames: [{ ...DESIGN_DEVICE_SPECS.desktop, id: 'frame', title: 'Frame', stepId: null,
        layers: [{ id: 'button', name: 'Button', kind: 'button', tokenRefs: {} }] }] });
    const exercise = (part: 'C1' | 'U1') => {
      const projectRoot = join(ctx.universeRoot, part);
      const store = createDesignStore({ projectRoot });
      mkdirSync(store.boardsDir, { recursive: true });
      writeFileSync(store.boardPath('old'), JSON.stringify(legacy));
      const event = (mutation: DesignBoardFlowMutation) => handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, mutation, now });
      try {
        check(part, 'legacy file read', store.loadBoard('old'), legacy);
        const mobile = event({ kind: 'switch-device', boardId: 'old', device: 'mobile' });
        check(part, 'event switched frame to mobile', [mobile.ok, mobile.board.activeDevice, mobile.board.frames[0]?.device], [true, 'mobile', 'mobile']);
        const undo = event({ kind: 'undo', boardId: 'old' });
        check(part, 'undo event result', [undo.ok, undo.board], [true, legacy]);
        check(part, 'reopened board', createDesignStore({ projectRoot }).loadBoard('old'), legacy);
      } catch (error) {
        failures.push(`${part} legacy desktop restored after switch and undo: expected restored board, observed ${JSON.stringify(error instanceof Error ? error.message : String(error))}`);
      }
    };
    exercise('C1');
    exercise('U1');
    {
      const projectRoot = join(ctx.universeRoot, 'E1');
      const store = createDesignStore({ projectRoot });
      mkdirSync(store.boardsDir, { recursive: true });
      writeFileSync(store.boardPath('old'), JSON.stringify(legacy));
      const before = readFileSync(store.boardPath('old'), 'utf8');
      let message = '';
      try {
        handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, mutation: { kind: 'save-board', board: { ...legacy, title: 'New edit' } }, now });
      } catch (error) { message = error instanceof Error ? error.message : String(error); }
      check('E1', 'new desktop edit refused for missing data-el', message.includes('missing data-el'), true);
      check('E1', 'refused edit leaves file unchanged', readFileSync(store.boardPath('old'), 'utf8'), before);
    }
    ctx.recorder.event('design.legacy-undo', { failures });
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
