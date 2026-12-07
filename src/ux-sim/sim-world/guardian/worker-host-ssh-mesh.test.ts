import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import type { MeshAcceptanceEvidence } from './worker-host-ssh-mesh.js';

const packRoot = join(import.meta.dir, '..', '..', 'worlds');
const scene = 'WORKER-HOST-SSH-MESH';

test('registered guardian mesh proves repair, idempotence and ownership on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-mesh-'));
  try {
    const expected: MeshAcceptanceEvidence = {
      initialGaps: ['missing-key', 'stale-address'],
      repairedConnections: 12,
      directedConnections: 12,
      repairWrites: 2,
      secondRunWrites: 0,
      nonMeshWriteRefused: true,
      nonMeshLinePreserved: true,
    };
    for (const seed of [1, 2, 3, 4, 5]) {
      const { rows } = await runSimWorldPackInProcess({
        world: 'guardian', packRoot, only: scene, seed, engine: 'both',
        expectFile: join(packRoot, 'expect', 'guardian.json'), expectBaseFile: null,
        runDir: join(root, String(seed)),
      });
      expect(rows.map(row => [row.scenario, row.engine, row.actual, row.verdict])).toEqual([
        [scene, 'legacy', 'pass', 'pass'],
        [scene, 'graph', 'pass', 'pass'],
      ]);
      for (const row of rows) {
        const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        expect(events).toContainEqual(expect.objectContaining({ kind: 'mesh.acceptance', data: expected }));
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
