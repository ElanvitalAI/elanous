import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from '../kernel.js';

test('nexus/DYNAMIC-APP-PRIVATE-DIR-REALPATH exercises the real publisher over the proof seeds', async () => {
  const pack = new URL('../../worlds/packs/nexus/dynamic-app-private-dir-realpath.yaml', import.meta.url);
  const { proof_seeds: seeds } = parse(readFileSync(pack, 'utf8')) as { proof_seeds: number[] };
  const stateRoot = mkdtempSync(join(tmpdir(), 'dynamic-app-private-dir-scenes-'));
  try {
    for (const seed of seeds) {
      const summary = await runSimWorlds({
        worldId: 'nexus', only: 'DYNAMIC-APP-PRIVATE-DIR-REALPATH',
        stateRoot, runId: `dynamic-app-private-dir-${seed}`,
        seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline',
      });
      expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
