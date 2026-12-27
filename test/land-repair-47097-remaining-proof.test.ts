import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

const packRoot = join(import.meta.dir, '..', 'src', 'ux-sim', 'worlds');

test('capped review refusal carries PASS or delegates FAIL through the supervisor pack', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-47097-proof-'));
  try {
    for (const scenarioId of ['LAND-REPAIR-47097-REST-REMAINING', 'LAND-REPAIR-47097-REST-REMAINING-REST-REMAINING']) {
      const result = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot, only: scenarioId, seed: 1, engine: 'both',
        expectFile: join(packRoot, 'expect', 'supervisors', `${scenarioId}.json`),
        expectBaseFile: null, runDir: root,
      });
      expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
        'legacy:pass:pass', 'graph:pass:pass',
      ]);
      for (const row of result.rows) {
        const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind?: string; data?: { pregateHead?: string; landedHeads?: string[] } });
        const pass = events.find(event => event.kind === 'land.cap.pass')?.data;
        expect(pass?.pregateHead).toBe('c'.repeat(40));
        expect(pass?.landedHeads).toEqual(['c'.repeat(40)]);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
