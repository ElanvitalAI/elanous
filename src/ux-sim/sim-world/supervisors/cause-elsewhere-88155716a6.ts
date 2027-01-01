// CAUSE-ELSEWHERE-88155716A6 — Ratchet accepts 43 registered land-train values
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RATCHET_TEST = 'scripts/ratchets/ops-value-reach.test.ts';
const LAND_TRAIN_TEST_NAME = 'headquarters land train values declare their reach in both registry pieces';

function runLandTrainRatchet(cwd: string): { ok: boolean; output: string } {
  const res = spawnSync('bun', ['test', RATCHET_TEST, '-t', LAND_TRAIN_TEST_NAME], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  return { ok: res.status === 0, output };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-88155716A6',
    title: 'Ratchet accepts 43 registered land-train values',
    async run(ctx) {
      const repoRoot = process.cwd();
      const simRepo = join(ctx.universeRoot, 'repo');
      mkdirSync(join(simRepo, 'graphs/policies/ops-values'), { recursive: true });
      for (const entry of ['src', 'scripts', 'test', 'package.json', 'bunfig.toml', 'node_modules']) {
        const srcPath = resolve(repoRoot, entry);
        if (existsSync(srcPath)) symlinkSync(srcPath, join(simRepo, entry));
      }
      cpSync(resolve(repoRoot, 'graphs/policies/ops-values.yaml'), join(simRepo, 'graphs/policies/ops-values.yaml'));
      cpSync(resolve(repoRoot, 'graphs/policies/ops-values'), join(simRepo, 'graphs/policies/ops-values'), { recursive: true });

      const landTrainPiecePath = join(simRepo, 'graphs/policies/ops-values/land-train.yaml');
      const basePiece = readFileSync(landTrainPiecePath, 'utf8').trimEnd();
      const extraKeys = [
        '  land-train.yaml#synthetic.extra_one: { type: int, min: 0, max: 1, owner: LAND, reach: headquarters }',
        '  land-train.yaml#synthetic.extra_two: { type: int, min: 0, max: 1, owner: LAND, reach: headquarters }',
        '  land-train.yaml#synthetic.extra_three: { type: int, min: 0, max: 1, owner: LAND, reach: headquarters }',
      ];
      writeFileSync(landTrainPiecePath, `${basePiece}\n${extraKeys.join('\n')}\n`, 'utf8');

      const reg43 = readOpsRegistry(join(simRepo, 'graphs/policies/ops-values.yaml'));
      const landTrainRows43 = reg43.keys.filter(row => row.file === 'land-train.yaml');
      assert.equal(landTrainRows43.length, 43, `expected 43 registered land-train values, got ${landTrainRows43.length}`);

      // C1 & U1: running the real ratchet test against 43 registered land-train values must pass.
      const res43 = runLandTrainRatchet(simRepo);
      ctx.recorder.event('ratchet-43-land-train', { ok: res43.ok, count: landTrainRows43.length });
      if (!res43.ok) {
        return simWorldFailure(res43.output.split('\n').find(l => l.includes('Expected') || l.includes('error:')) ?? 'ratchet failed on 43 land-train values', res43.output);
      }

      // E1: clean main (40 values) and always-ratchets membership remain intact, and missing reach still fails.
      const resMain = runLandTrainRatchet(repoRoot);
      assert.equal(resMain.ok, true, `ratchet failed on clean main: ${resMain.output}`);
      assert.equal(resolveAlwaysRatchetTests(repoRoot).includes(RATCHET_TEST), true, 'ops-value-reach.test.ts missing from always-ratchets');

      writeFileSync(
        landTrainPiecePath,
        `${basePiece}\n${extraKeys.join('\n')}\n  land-train.yaml#synthetic.bad_reach: { type: int, min: 0, max: 1, owner: LAND, reach: launch }\n`,
        'utf8',
      );
      const resBadReach = runLandTrainRatchet(simRepo);
      assert.equal(resBadReach.ok, false, 'ratchet must still reject non-headquarters land-train values');

      ctx.recorder.event('ratchet-verified', { count43: landTrainRows43.length, mainOk: resMain.ok, badReachRejected: !resBadReach.ok });
      return { ok: true };
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-64866-PROOF',
    title: 'The ratchet repair and the proof-only landing rule work together',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
      assert.ok(policy.proofOnly && policy.systemLands, 'landing proof policy is unavailable');
      const cell = 'CAUSE-ELSEWHERE-88155716A6';
      const files = [
        RATCHET_TEST,
        'src/ux-sim/sim-world/supervisors/cause-elsewhere-88155716a6.ts',
        'src/ux-sim/worlds/expect/supervisors/cause-elsewhere-88155716a6.json',
        'src/ux-sim/worlds/packs/supervisors/cause-elsewhere-88155716a6.yaml',
      ].map(path => ({ path, removed: '0' }));
      const facts = {
        ...policy.proofOnly,
        kinds: policy.systemLands.kinds,
        body: '',
        names: [cell],
        cells: [{ id: cell, kind: 'code', owner: null }],
      };
      assert.equal(proofOnly(files, facts)?.cell, cell, 'unexplained tests-only change must be refused');
      const body = 'Changes: tests only — the requested repair is to a ratchet test, and the scene proves it accepts additional registered land-train values while enforcing reach.';
      assert.equal(proofOnly(files, { ...facts, body }), null, 'explained tests-only repair must pass the landing rule');
      ctx.recorder.event('proof-only-explanation', { refusedWithoutExplanation: true, acceptedWithExplanation: true });
      return simWorldScenarios[0]!.run(ctx);
    },
  },
];
