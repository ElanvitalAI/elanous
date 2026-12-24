import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../design/design-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-SWITCH-DEVICE-OWN-BOARD',
  title: 'A device switch changes only its named board',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, label: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part} ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    const now = '2026-01-01T00:00:00.000Z';
    const makeBoard = (id: string) => createDesignBoard({ id, projectId: 'project', title: id, activeDevice: 'desktop', updatedAt: now,
      frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'desktop', width: 1280, height: 800, layers: [] }] });
    for (const part of ['C1', 'U1'] as const) {
      try {
        const projectRoot = join(ctx.universeRoot, part);
        const store = createDesignStore({ projectRoot });
        store.saveBoard(makeBoard('named'));
        const other = store.saveBoard(makeBoard('other'));
        const beforeNamed = readFileSync(store.boardPath('named'), 'utf8');
        const beforeOther = readFileSync(store.boardPath('other'), 'utf8');
        let outcome = 'accepted';
        try {
          handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, board: other, mutation: { kind: 'switch-device', boardId: 'named', device: 'mobile' }, now });
        } catch (error) { outcome = error instanceof Error ? error.message : String(error); }
        check(part, 'named board named with a different supplied board is refused', outcome, 'mutation boardId mismatch: named !== other');
        check(part, 'named board file remains unchanged', readFileSync(store.boardPath('named'), 'utf8') === beforeNamed, true);
        check(part, 'other board file remains unchanged', readFileSync(store.boardPath('other'), 'utf8') === beforeOther, true);
      } catch (error) {
        failures.push(`${part} mismatch event completes the refusal checks: expected checks completed, observed ${JSON.stringify(String(error))}`);
      }
    }
    for (const supplied of [true, false]) {
      try {
        const projectRoot = join(ctx.universeRoot, supplied ? 'E1-same' : 'E1-absent');
        const store = createDesignStore({ projectRoot });
        const board = store.saveBoard(makeBoard('named'));
        const result = handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, ...(supplied ? { board } : {}), mutation: { kind: 'switch-device', boardId: 'named', device: 'mobile' }, now });
        const reopened = createDesignStore({ projectRoot }).loadBoard('named');
        check('E1', `${supplied ? 'same' : 'absent'} board event and persisted device`, [result.ok, result.board.id, result.board.activeDevice, result.board.frames[0]?.device, reopened?.activeDevice, reopened?.frames[0]?.device], [true, 'named', 'mobile', 'mobile', 'mobile', 'mobile']);
      } catch (error) {
        failures.push(`E1 ${supplied ? 'same' : 'absent'} board switches: expected mobile persisted, observed ${JSON.stringify(String(error))}`);
      }
    }
    ctx.recorder.event('design.switch-device-own-board', { failures });
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
