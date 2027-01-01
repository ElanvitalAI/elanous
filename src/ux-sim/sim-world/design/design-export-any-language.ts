// DESIGN-EXPORT-ANY-LANGUAGE — a picture with a Korean name is put on a board and its frame is saved through the same route: the id the board made
// from the name is accepted, and ids with a space, an emoji, a path or a name Windows keeps for itself stay inside the outputs folder.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';
import { exportFrame, fail, savedBoard } from './design-export-png-html.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-EXPORT-ANY-LANGUAGE',
  title: 'A frame named in Korean is saved as PNG · SVG · HTML, and no id leads out of the outputs folder',
  run: async (ctx) => {
    const projectRoot = join(ctx.universeRoot, 'project'), path = `${DESIGN_BOARDS_PATH}/signup`;
    const board = savedBoard(projectRoot);
    const put = await handleDesignBoards(new Request(`http://sim${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      action: 'canvas-ops', ops: [{ op: 'add-frame', title: '보고서', width: 300, height: 200, layers: [{ name: '보고서', kind: 'text', text: '보고서', at: { x: 10, y: 20, w: 200, h: 40 } }] }] }) }),
      path, { resolveRepository: () => ({ repoRoot: projectRoot, repoSource: 'config' }) });
    if (put.status !== 200) return fail(`the picture was not put on the board: ${put.status}`);
    const store = createDesignStore({ projectRoot }), now = store.loadBoard(board.id)!, made = now.frames.at(-1)!;
    if (made.id !== '보고서') return fail(`the board called the frame ${made.id}`);
    const odd = ['봄 세일', '🎉', '../x', 'CON'];
    store.saveBoard({ ...now, frames: [...now.frames, ...odd.map((id, n) => ({ ...made, id, layers: [{ ...made.layers[0]!, id: `odd-${n}` }] }))] });
    const outputs = join(projectRoot, '.elanous', 'outputs'), all: string[] = [];
    for (const id of [made.id, ...odd]) {
      const saved = await exportFrame(projectRoot, board.id, id);
      ctx.recorder.event('design.export.language', { id, status: saved.status });
      if (saved.status !== 200 || saved.files.length !== 3) return fail(`${id} was not saved: ${saved.status}`);
      if (saved.files.some((file) => dirname(file) !== outputs)) return fail(`${id} left the outputs folder`);
      all.push(...saved.files);
    }
    if (new Set(all).size !== all.length || readdirSync(outputs).length !== all.length + 1) return fail('two frames share a file');
    if (!all[0]!.endsWith('signup-보고서.png')) return fail(`the Korean name was lost: ${all[0]}`);
    return (await exportFrame(projectRoot, board.id, '없는-것')).status === 404 ? { ok: true as const } : fail('an id the board does not hold was accepted');
  },
}];
