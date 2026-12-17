// DESIGN-EXPORT-REPEAT — exporting the edited frame again through the same route succeeds under a new name and leaves the
// first export untouched (DESIGN-EXPORT-PNG-HTML · repeat).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import type { SimWorldScenario } from '../types.js';
import { exportFrame, fail, savedBoard } from './design-export-png-html.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-EXPORT-REPEAT',
  title: 'Re-exporting an edited frame succeeds and keeps the earlier export',
  run: async (ctx) => {
    const projectRoot = join(ctx.universeRoot, 'project');
    const board = savedBoard(projectRoot);
    const first = await exportFrame(projectRoot, board.id, 'start');
    if (first.status !== 200) return fail(`first export status ${first.status}`);
    const firstSvg = readFileSync(first.files[1]!, 'utf8');
    const frame = board.frames[0]!;
    createDesignStore({ projectRoot }).saveBoard({ ...board, frames: [{ ...frame, layers: frame.layers.map((layer) => layer.id === 'cta' ? { ...layer, text: '시작하기' } : layer) }] });
    const second = await exportFrame(projectRoot, board.id, 'start');
    ctx.recorder.event('design.export.repeat', { first: first.status, second: second.status });
    if (second.status !== 200 || second.files.some((file, index) => file === first.files[index])) return fail(`second export status ${second.status}`);
    if (!readFileSync(second.files[1]!, 'utf8').includes('>시작하기</text>')) return fail('second export misses the edit');
    if (readFileSync(first.files[1]!, 'utf8') !== firstSvg) return fail('first export was overwritten');
    return { ok: true as const };
  },
}];
