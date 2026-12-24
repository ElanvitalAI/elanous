import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../design/design-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DEVICE-SWITCH-NAMES-ITS-BOARD',
  title: 'A device switch names the board it changes',
  run: async (ctx) => {
    const projectRoot = mkdtempSync(join(ctx.universeRoot, 'device-board-'));
    const failures: string[] = [];
    const at = '2026-12-24T00:00:00.000Z';
    const eventType = 'design.board.flow.requested' as const;
    try {
      const a = createDesignBoard({ id: 'board-a', projectId: 'project', title: 'A', activeDevice: 'mobile', updatedAt: at });
      const b = createDesignBoard({ id: 'board-b', projectId: 'project', title: 'B', activeDevice: 'mobile', updatedAt: at });
      const store = createDesignStore({ projectRoot });
      handleDesignBoardEvent({ type: eventType, projectRoot, board: a, now: at });
      handleDesignBoardEvent({ type: eventType, projectRoot, board: b, now: at });
      const beforeA = readFileSync(store.boardPath(a.id));
      const beforeB = readFileSync(store.boardPath(b.id));
      let refusal = '';
      let accepted = false;
      try {
        handleDesignBoardEvent({ type: eventType, projectRoot, board: b, mutation: { kind: 'switch-device', boardId: a.id, device: 'desktop' }, now: at });
        accepted = true;
      } catch (error) { refusal = error instanceof Error ? error.message : String(error); }
      const unchangedA = beforeA.equals(readFileSync(store.boardPath(a.id)));
      const unchangedB = beforeB.equals(readFileSync(store.boardPath(b.id)));
      const mismatchRefused = !accepted && refusal.includes('mutation boardId mismatch');
      if (!mismatchRefused || !unchangedA || !unchangedB) {
        const details = `expected mismatch refused and board-a/board-b bytes unchanged; observed accepted=${accepted}, refusal=${JSON.stringify(refusal)}, board-a unchanged=${unchangedA}, board-b unchanged=${unchangedB}`;
        failures.push(`C1 ${details}`, `U1 exported handleDesignBoardEvent: ${details}`);
      }
      // Each positive case starts from a clean board, regardless of the mismatch outcome.
      handleDesignBoardEvent({ type: eventType, projectRoot, board: a, now: at });
      handleDesignBoardEvent({ type: eventType, projectRoot, board: b, now: at });
      let matching = 'not attempted';
      let boardless = 'not attempted';
      try {
        const result = handleDesignBoardEvent({ type: eventType, projectRoot, board: a, mutation: { kind: 'switch-device', boardId: a.id, device: 'desktop' }, now: at });
        matching = `${result.board.id}/${result.board.activeDevice}/${store.loadBoard(a.id)?.activeDevice}`;
      } catch (error) { matching = `error: ${String(error)}`; }
      try {
        const result = handleDesignBoardEvent({ type: eventType, projectRoot, mutation: { kind: 'switch-device', boardId: b.id, device: 'desktop' }, now: at });
        boardless = `${result.board.id}/${result.board.activeDevice}/${store.loadBoard(b.id)?.activeDevice}`;
      } catch (error) { boardless = `error: ${String(error)}`; }
      if (matching !== 'board-a/desktop/desktop' || boardless !== 'board-b/desktop/desktop') {
        failures.push(`E1 expected matching=board-a/desktop/desktop and boardless=board-b/desktop/desktop; observed matching=${matching}, boardless=${boardless}`);
      }
      ctx.recorder.event('device-switch-names-its-board', { accepted, refusal, unchangedA, unchangedB, matching, boardless });
      if (failures.length) {
        const reason = failures.join('\u2028');
        return { ok: false, reason, diff: reason };
      }
      return { ok: true };
    } finally { rmSync(projectRoot, { recursive: true, force: true }); }
  },
}];
