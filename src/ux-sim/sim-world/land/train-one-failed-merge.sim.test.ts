import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { CASES, redOf } from './train-one-failed-merge.js';
for (const name of CASES) test(name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-merge-scene-'));
  try { expect(await redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('the land pack loads the first merge failure scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-merge-pack-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({ world: 'land', seed: 1, engine: 'graph', only: CASES[0], runDir: root,
      packRoot: worlds, expectFile: join(worlds, 'expect/land/TRAIN-ONE-FAILED-MERGE-LEAVES-THE-REST.json'), expectBaseFile: null });
    expect(rows).toEqual([expect.objectContaining({ scenario: CASES[0], verdict: 'pass' })]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
