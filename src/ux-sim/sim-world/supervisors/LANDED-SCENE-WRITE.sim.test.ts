import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, type DocumentaryContractCheck, verifyDocumentaryAcceptanceContract } from './LANDED-SCENE-WRITE.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

test('supervisors/LANDED-SCENE-WRITE is registered in world pack and passes in both engines', async () => {
  const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  const entry = pack.scenarios.find(row => row.id === 'LANDED-SCENE-WRITE');
  expect(entry).toEqual({
    id: 'LANDED-SCENE-WRITE',
    module: 'src/ux-sim/sim-world/supervisors/LANDED-SCENE-WRITE.ts',
  });

  const expectTable = readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'));
  expect(expectTable.entries['supervisors/LANDED-SCENE-WRITE']?.expect).toBe('green');
  expect(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/landed-scene-write.yaml'), 'utf8'))
    .toContain('id: LANDED-SCENE-WRITE');

  for (const engine of ['legacy', 'graph'] as const) {
    const universeRoot = mkdtempSync(join(tmpdir(), `landed-scene-write-${engine}-`));
    const events: Array<{ name: string; data: unknown }> = [];
    try {
      const ctx = {
        world: 'supervisors',
        scenarioId: 'LANDED-SCENE-WRITE',
        seed: 1,
        engine,
        universeRoot,
        recorder: { event: (name: string, data: unknown) => { events.push({ name, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result).toEqual({ ok: true });
      const registered = events.find(e => e.name === 'landed-scene-write.registered-scenes')?.data as Record<string, { ok: boolean; actual: string }>;
      expect(registered['FAST-LANE-REVIEW-FAIL-BLOCKS']?.ok).toBe(true);
      expect(registered['FAST-LANE-REVIEW-FAIL-BLOCKS']?.actual).toBe('pass');
      expect(registered['MAIN-RED-A31051B7E163']?.ok).toBe(true);
      expect(registered['MAIN-RED-A31051B7E163']?.actual).toBe('pass');
      const docEvent = events.find(e => e.name === 'landed-scene-write.documentary-contract')?.data as DocumentaryContractCheck;
      expect(docEvent).toEqual({ ok: true, reason: 'ok', routeCount: 5, linkCount: 13, missingTargets: [] });
      const brokenDocEvent = events.find(e => e.name === 'landed-scene-write.unmet-documentary-contract')?.data as { ok: boolean };
      expect(brokenDocEvent.ok).toBe(false);
      const admissionEvent = events.find(e => e.name === 'landed-scene-write.unmet-review-admission')?.data as {
        before: string; after: string; reviewFail: boolean; disabledLane: string;
      };
      expect(admissionEvent).toEqual({ before: 'board', after: 'held', reviewFail: true, disabledLane: 'board' });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
}, 60_000);

test('disabling mutation: missing documentary contract or missing target fails verification', () => {
  const root = mkdtempSync(join(tmpdir(), 'landed-scene-write-mutation-'));
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'ELANOUS-BROWSER.md'), '# Browser\n### 8.1 0.4.24 browser SOTA map (BROWSER-SOTA-UMBRELLA-0424-MAP)\n## 9. End\n');
    writeFileSync(join(root, 'BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md'), 'd3da763093\n');
    const result = verifyDocumentaryAcceptanceContract(root);
    expect(result.ok).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
