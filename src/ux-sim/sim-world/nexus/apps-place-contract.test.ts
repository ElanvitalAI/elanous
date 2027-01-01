import { expect, test } from 'bun:test';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const pack = new URL('../../worlds/packs/nexus/apps-place-contract.yaml', import.meta.url);
const expectations = new URL('../../worlds/expect/nexus/apps-place-contract.json', import.meta.url);

test('nexus/APPS-PLACE-CONTRACT is registered as a green scene', () => {
  expect(existsSync(pack), 'expected scene pack to exist, observed missing').toBe(true);
  expect(readFileSync(pack, 'utf8')).toContain('id: APPS-PLACE-CONTRACT');
  expect(existsSync(expectations), 'expected scene expectations to exist, observed missing').toBe(true);
  const entries = JSON.parse(readFileSync(expectations, 'utf8')).entries;
  expect(entries['nexus/APPS-PLACE-CONTRACT']?.expect).toBe('green');
});

test('place and newer routes work through the real app handler', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'place-repair-'));
  try {
    for (const [worldId, only] of [['supervisors', 'GOAL-LAND-REPAIR-64572-PROOF'], ['nexus', 'APPS-PLACE-CONTRACT']] as const) {
      const summary = await runSimWorlds({ worldId, only, stateRoot, runId: only, seed: 1, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
