// A corrupt receipt collection must not hide an otherwise readable grid book.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGridRunTable } from '../../../kit/run-table/grids.js';
import { envelope } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-ONE-VIEW-REST-REMAINING', title: 'Unreadable captain receipts do not hide their work',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'grid');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'broken-rows.json'), JSON.stringify({ batch: 'a', captain: 'captain-a', chunk: { envelopes: [envelope({ do: 'Work remains visible' })] }, running: {}, rows: { broken: true } }));
    const page = readGridRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'));
    assert.deepEqual(page.grids.grids.map(g => [g.captain, g.pieces.map(p => [p.work, p.state]), g.minutes, g.unread]), [
      ['captain-a', [['Work remains visible', 'unknown']], null, ['captain receipts could not be read', 'minutes could not be read for every captain turn', 'money could not be read from attributable receipts']],
    ]);
    assert.deepEqual(page.grids.unread, []);
    return { ok: true, reason: 'A malformed receipt collection is reported without losing its captain and work.' };
  },
}];
