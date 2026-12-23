import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimKit } from '../../simkit/run.js';

const SCENES = [
  {
    id: 'MAIN-RED-GH-GOVERNOR-HEAVY-READERS',
    module: 'src/ux-sim/sim-world/supervisors/MAIN-RED-GH-GOVERNOR-HEAVY-READERS.ts',
    expectFile: 'src/ux-sim/worlds/expect/supervisors/MAIN-RED-GH-GOVERNOR-HEAVY-READERS.json',
    packFile: 'src/ux-sim/worlds/packs/supervisors/MAIN-RED-GH-GOVERNOR-HEAVY-READERS.yaml',
  },
  {
    id: 'PR-TRIAGE-FLEET-REPO-PATH',
    module: 'src/ux-sim/sim-world/supervisors/PR-TRIAGE-FLEET-REPO-PATH.ts',
    expectFile: 'src/ux-sim/worlds/expect/supervisors/PR-TRIAGE-FLEET-REPO-PATH.json',
    packFile: 'src/ux-sim/worlds/packs/supervisors/PR-TRIAGE-FLEET-REPO-PATH.yaml',
  },
] as const;

const repoRoot = resolve(import.meta.dir, '../../../..');

for (const scene of SCENES) {
  const ref = `supervisors/${scene.id}`;

  test(`${scene.id} is registered in supervisors world pack with green expectation`, () => {
    expect(simWorldScenes('supervisors')?.has(scene.id)).toBe(true);
    expect(sceneModule('supervisors', scene.id)).toBe(scene.module);
    const pack = parse(readFileSync(resolve(repoRoot, scene.packFile), 'utf8')) as {
      scenarios: Array<{ id: string; module: string }>;
    };
    expect(pack.scenarios.some(s => s.id === scene.id && s.module === scene.module)).toBe(true);
    const exp = JSON.parse(readFileSync(resolve(repoRoot, scene.expectFile), 'utf8')) as {
      entries: Record<string, { expect: string }>;
    };
    expect(exp.entries[ref]?.expect).toBe('green');
  });

  test(`${scene.id} passes SimKit with 5 seeds`, async () => {
    const parent = mkdtempSync(join(tmpdir(), `simkit-${scene.id.toLowerCase()}-`));
    try {
      const { graphStatus, receipt } = await runSimKit({
        ref,
        seeds: [1, 2, 3, 4, 5],
        isolate: 'inline',
        parent,
        publish: () => null,
        sourceHead: null,
        isolationDeps: { lockParent: parent, portFree: async () => true },
      });
      expect({
        graphStatus,
        verdict: receipt.verdict,
        diffs: receipt.runs.flatMap(run => (run.firstDiff ? [run.firstDiff] : [])),
      }).toMatchObject({ graphStatus: 'done', verdict: 'green', diffs: [] });
      expect(receipt.scenes).toEqual([scene.id]);
      expect(receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 120_000);
}
