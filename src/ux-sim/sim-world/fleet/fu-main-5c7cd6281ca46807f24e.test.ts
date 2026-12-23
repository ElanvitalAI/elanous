import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';
import { recoveryProof, simWorldScenarios as opsScenes } from '../ops/fu-main-5c7cd6281ca46807f24e.js';
import { simWorldScenarios as supervisorScenes } from '../supervisors/goal-fu-main-5c7cd6281ca46807f24e-proof.js';

const repoRoot = resolve(import.meta.dir, '../../../..');
const packRoot = join(repoRoot, 'src/ux-sim/worlds');
for (const [worldId, only, slug, scenes] of [
  ['ops', 'FU-MAIN-5C7CD6281CA46807F24E', 'fu-main-5c7cd6281ca46807f24e', opsScenes],
  ['supervisors', 'GOAL-FU-MAIN-5C7CD6281CA46807F24E-PROOF', 'goal-fu-main-5c7cd6281ca46807f24e-proof', supervisorScenes],
] as const) {
  test(`${worldId} recovery pack passes both engines with its green expectation`, async () => {
    const module = `src/ux-sim/sim-world/${worldId}/${slug}.ts`;
    const packFile = join(packRoot, 'packs', worldId, `${slug}.yaml`);
    const expectFile = join(packRoot, 'expect', worldId, `${slug}.json`);
    expect(parseYaml(readFileSync(packFile, 'utf8'))).toEqual({
      schema: 1, world: worldId, scenarios: [{ id: only, module }],
    });
    expect(loadSimWorldPack(worldId, packRoot).scenarios.filter(row => row.id === only)).toEqual([{ id: only, module }]);
    expect(JSON.parse(readFileSync(expectFile, 'utf8'))).toMatchObject({
      schema: 1, entries: { [`${worldId}/${only}`]: { expect: 'green' } },
    });
    expect(scenes.map(scene => scene.id)).toEqual([only]);
    expect(scenes[0]!.run).toBe(recoveryProof);

    const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'recovery-proof-'));
    try {
      const result = await runSimWorlds({ worldId, only, seed: 1, engine: 'both', stateRoot: root, packRoot,
        runId: 'recovery-proof', expectFile, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(({ engine, expected, actual, verdict, diffFirstLine, observedReason }) =>
        ({ engine, expected, actual, verdict, diffFirstLine, observedReason }))).toEqual([
        { engine: 'legacy', expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null },
        { engine: 'graph', expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null },
      ]);
      expect(result.ok).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120000);
}
