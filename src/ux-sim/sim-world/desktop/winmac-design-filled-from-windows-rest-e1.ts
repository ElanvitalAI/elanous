// Two separately created design boards with the same name remain distinct in the table.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-DESIGN-FILLED-FROM-WINDOWS-REST-E1',
  title: 'Two design boards can have the same name',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'project');
    mkdirSync(root, { recursive: true });
    let id = 0;
    const deps = {
      resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }),
      instanceRoot: () => ctx.universeRoot,
      newId: () => `board-${++id}`,
      readApprovedWindow: async () => ({ app: 'Orders', title: 'Same name', elements: [
        { layer: 'ax' as const, role: 'window', name: 'Orders', box: { x: 100, y: 200, w: 800, h: 600 } },
        { layer: 'ax' as const, role: 'button', name: 'Send', box: { x: 130, y: 290, w: 60, h: 30 } },
      ] }),
    };
    const call = (method: string, body?: object) => handleDesignBoards(new Request(`http://localhost${DESIGN_BOARDS_PATH}`, {
      method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
    }), DESIGN_BOARDS_PATH, deps);
    const first = await call('POST', { action: 'import-window', app: 'Orders' });
    const second = await call('POST', { action: 'import-window', app: 'Orders' });
    const imported = await first.json() as { board?: { frames?: { layers?: { name: string }[] }[] }; leftOut?: number };
    const filled = { layers: imported.board?.frames?.[0]?.layers?.map(layer => layer.name), leftOut: imported.leftOut };
    const filledExpected = { layers: ['Send'], leftOut: 0 };
    ctx.recorder.event('desktop.check', { name: 'approved window still fills the design', actual: filled, expected: filledExpected });
    if (JSON.stringify(filled) !== JSON.stringify(filledExpected)) return { ok: false, diff: `expected ${JSON.stringify(filledExpected)}, got ${JSON.stringify(filled)}`, reason: 'window import changed' };
    const listed = await call('GET');
    const data = await listed.json() as { boards?: { id: string; title: string }[] };
    const actual = { statuses: [first.status, second.status, listed.status], rows: data.boards?.map(({ id, title }) => ({ id, title })).sort((a, b) => a.id.localeCompare(b.id)) };
    const expected = { statuses: [201, 201, 200], rows: [{ id: 'board-1', title: 'Same name' }, { id: 'board-2', title: 'Same name' }] };
    ctx.recorder.event('desktop.check', { name: 'two distinct rows with the same name', actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`, reason: 'same-name rows differ' };
    return { ok: true };
  },
}];
