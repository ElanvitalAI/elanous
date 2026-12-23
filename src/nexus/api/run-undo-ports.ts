import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { revertApply } from '../../../apps/desktop/src/design/apply-to-code.js';
import { createDesignStore } from '../../../apps/desktop/src/design/design-store.js';
import type { UndoRow } from '../../rtcu/run-undo.js';
import { boardRevision, handleDesignBoards } from './design-boards.js';
import { DESIGN_BOARDS_PATH } from './rest-route-paths.js';

/** Adapters for the persisted handles: never treat an unreadable target as unchanged. */
export const runUndoPorts = {
  async hashOf(row: UndoRow): Promise<string | null> {
    try {
      if (row.kind === 'file') return createHash('sha256').update(readFileSync(row.target)).digest('hex');
      if (row.kind === 'canvas') {
        const { project } = JSON.parse(row.handle) as { project: string };
        const board = createDesignStore({ projectRoot: project }).loadBoard(row.target);
        return board ? boardRevision(board) : null;
      }
      return null;
    } catch { return null; }
  },
  async back(row: UndoRow): Promise<void> {
    if (row.kind === 'file') {
      const { project, id } = JSON.parse(row.handle) as { project: string; id: string };
      const result = revertApply(project, id);
      if (result.status !== 'reverted') throw new Error(result.reason);
      return;
    }
    if (row.kind === 'canvas') {
      const { project, board } = JSON.parse(row.handle) as { project: string; board: Record<string, unknown> };
      const path = `${DESIGN_BOARDS_PATH}/${encodeURIComponent(row.target)}`;
      const response = await handleDesignBoards(new Request(new URL(path, import.meta.url), {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...board, revision: row.afterHash }),
      }), path, { resolveRepository: () => ({ repoRoot: project, repoSource: 'project' }) });
      if (!response.ok) throw new Error(`Board restore refused (${response.status})`);
      return;
    }
    throw new Error('This step cannot be undone');
  },
};
