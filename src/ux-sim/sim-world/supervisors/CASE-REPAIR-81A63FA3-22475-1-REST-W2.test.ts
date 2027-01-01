import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { parse } from 'yaml';
import { simWorldScenarios } from './CASE-REPAIR-81A63FA3-22475-1-REST-W2.js';

test('supervisors pack and expect registry cover CASE-REPAIR-81A63FA3-22475-1-REST-W2', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/supervisors/CASE-REPAIR-81A63FA3-22475-1-REST-W2.yaml', 'utf8'));
  expect(pack.world).toBe('supervisors');
  expect(pack.scenarios).toContainEqual({
    id: 'CASE-REPAIR-81A63FA3-22475-1-REST-W2',
    module: 'src/ux-sim/sim-world/supervisors/CASE-REPAIR-81A63FA3-22475-1-REST-W2.ts',
  });

  const expectTable = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/CASE-REPAIR-81A63FA3-22475-1-REST-W2.json', 'utf8')) as {
    entries: Record<string, { expect?: string }>;
  };
  expect(expectTable.entries['supervisors/CASE-REPAIR-81A63FA3-22475-1-REST-W2']?.expect).toBe('green');
});

test('CASE-REPAIR-81A63FA3-22475-1-REST-W2 proves batch replanning after cache invalidation and E1 preservation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'case-repair-w2-'));
  const recorder = new Proxy({}, { get: () => () => undefined });
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder, seed: 1 } as never);
    if (!result.ok) throw Error(JSON.stringify(result));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});