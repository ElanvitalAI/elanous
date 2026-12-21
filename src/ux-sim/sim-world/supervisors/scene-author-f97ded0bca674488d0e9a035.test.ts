import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registeredScenes, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('a disabled HOLD mail action cannot earn a passing receipt', async () => {
  const file = registeredScenes('judge-butler').find(f => f.endsWith('JUDGE-BUTLER-UNOWNED-HOLD.yaml'))!;
  const { scene } = parseElanSimScene(readFileSync(file, 'utf8'));
  const receipt = await runElanSimScene({ ...scene!, overlay: {
    merge: null, replace: [{ from: 'id: hold-owner-mail,', to: 'id: disabled-owner-mail,' }],
  } });
  expect(receipt.verdict).toBe('fail');
  expect(receipt.reason).toContain('hold-owner-mail');
});

test('LAND-REPAIR-46079 passes both supervisors engines', async () => {
  const only = 'GOAL-LAND-REPAIR-46079-PROOF';
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only, engine: 'both', seed: 1, runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
