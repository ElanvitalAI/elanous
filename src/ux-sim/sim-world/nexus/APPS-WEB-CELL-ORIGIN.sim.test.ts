import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from '../kernel.js';

test('nexus/APPS-WEB-CELL-ORIGIN checks live Nexus listener and relay frame responses over the proof seeds', async () => {
  const pack = new URL('../../worlds/packs/nexus/APPS-WEB-CELL-ORIGIN.yaml', import.meta.url);
  const { proof_seeds: seeds } = parse(readFileSync(pack, 'utf8')) as { proof_seeds: number[] };
  const stateRoot = mkdtempSync(join(tmpdir(), 'app-web-cell-scenes-'));
  try {
    for (const seed of seeds) {
      const summary = await runSimWorlds({
        worldId: 'nexus', only: 'APPS-WEB-CELL-ORIGIN', stateRoot, runId: `app-web-cell-${seed}`,
        seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline',
      });
      expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
