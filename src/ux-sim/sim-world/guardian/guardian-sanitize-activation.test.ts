import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = join(import.meta.dir, '..', '..', 'worlds');
const shard = 'guardian-sanitize-activation';
const scene = 'WORKER-HOST-SSH-MESH-5-3';

test('guardian YAML sanitation invokes the shared mesh op on both engines for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-mesh-activation-'));
  try {
    for (const seed of [1, 2, 3]) {
      const { rows } = await runSimWorldPackInProcess({
        world: 'guardian', packRoot, only: scene, seed, engine: 'both',
        expectFile: join(packRoot, 'expect', 'guardian', `${shard}.json`), expectBaseFile: null,
        runDir: join(root, String(seed)),
      });
      const failures = rows.filter(row => row.verdict !== 'pass').map(row => readFileSync(join(row.dir, 'events.jsonl'), 'utf8'));
      expect(failures).toEqual([]);
      expect(rows.map(row => [row.scenario, row.engine, row.actual])).toEqual([[scene, 'legacy', 'pass'], [scene, 'graph', 'pass']]);
      for (const row of rows) {
        const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        expect(events).toContainEqual(expect.objectContaining({ kind: 'mesh.activation', data: expect.objectContaining({
          meshRows: 1, rowsOk: true, probesOk: true, convergeOk: true, duplicateExit: 2, unchangedOnRefusal: true,
        }) }));
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
