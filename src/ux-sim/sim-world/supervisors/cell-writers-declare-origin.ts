import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { missingCellOrigins } from '../../../kit/principles-lint/door-callers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-WRITERS-DECLARE-ORIGIN',
  title: 'Cell writers declare their origin',
  async run(ctx) {
    const source = resolve(import.meta.dir, '../../../..');
    const green = missingCellOrigins(source);
    cpSync(join(source, 'src'), join(ctx.universeRoot, 'src'), { recursive: true });
    const target = join(ctx.universeRoot, 'src/land-graph/desktop-daily-regression.ts');
    const before = readFileSync(target, 'utf8');
    const fixed = 'addItem(board, { ...cell, origin: cell.origin })';
    const broken = 'addItem(board, cell)';
    if (!before.includes(fixed)) return { ok: false, reason: 'mutation target missing', diff: fixed };
    writeFileSync(target, before.replace(fixed, broken));
    const red = missingCellOrigins(ctx.universeRoot);
    ctx.recorder.event('origin-audit', { green, red });
    return green.length === 0 && red.length === 1 && red[0] === 'src/land-graph/desktop-daily-regression.ts: addItem(board, cell)'
      ? { ok: true }
      : { ok: false, reason: 'cell writer audit did not detect the missing origin', diff: JSON.stringify({ green, red }) };
  },
}];
