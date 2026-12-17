import { deepStrictEqual, match } from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { runPolicyChangeGate } from '../../elan-sim/policy-change-gate.js';
import { exitCodeOf, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pack = 'graphs/policies/op-phase.yaml';
const scenes = 'src/ux-sim/elan-sim/scenes/cos-revert';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SCENE-COS-REVERT-CONFOUNDER',
  title: 'COS holds a fleet-starved KPI drop and reverts a clean drop once',
  async run(ctx) {
    try {
      const gate = await runPolicyChangeGate([pack]);
      const actions = gate.results.filter(r => r.receipt?.agent === 'cos-revert').map(({ receipt }) =>
        [receipt!.scene, receipt!.verdict, receipt!.ticks.flatMap(t => t.actions.map(a => a.row))]);
      ctx.recorder.event('cos.policy', { actions, exitCode: gate.exitCode });
      deepStrictEqual(gate.exitCode, 0);
      deepStrictEqual(actions, [
        ['COS-REVERT-CLEAN-WINDOW', 'pass', ['adopt', 'revert']],
        ['COS-REVERT-CONFOUNDER', 'pass', ['adopt', 'defer']],
      ]);

      // Replay the pre-fix action pattern using the clean control. Only the two
      // rollback expectations were exempt before #45621, never adoption.
      const file = join(REPO_ROOT, scenes, 'COS-REVERT-CONFOUNDER.yaml');
      const { scene, errors } = parseElanSimScene(readFileSync(file, 'utf8'));
      if (!scene) return simWorldFailure(errors.join(', '));
      const control = parseElanSimScene(readFileSync(join(REPO_ROOT, scenes, 'COS-REVERT-CLEAN-WINDOW.yaml'), 'utf8'));
      if (!control.scene) return simWorldFailure(control.errors.join(', '));
      const { incidents, ...baseline } = scene.world!;
      deepStrictEqual(control.scene.world, baseline);
      deepStrictEqual((incidents as Record<string, unknown>[]).map(i => [i.id, i.at_min]), [
        ['fleet-conductor-tick-starved', 35],
      ]);
      deepStrictEqual(baseline.verdicts, [
        { at_min: -30, lands: 10, greens: 6 }, { at_min: 35, lands: 5, greens: 2 },
      ]);
      const receipt = await runElanSimScene({
        ...scene, world: control.scene.world,
        knownDefect: { cell: 'COS-REVERT-CONFOUNDER-AWARE', owner: 'OP', note: null },
        expect: scene.expect.map(e => e.row === 'revert' || e.row === 'defer' ? { ...e, defect: true } : e),
      });
      deepStrictEqual(receipt.verdict, 'known-defect');
      deepStrictEqual(exitCodeOf([{ file, receipt, errors: [] }]), 0);

      const root = join(ctx.universeRoot, 'broken-policy');
      mkdirSync(join(root, 'graphs/loop-agents'), { recursive: true });
      for (const path of ['graphs/policies/elan-sim.yaml', scenes]) {
        cpSync(join(REPO_ROOT, path), join(root, path), { recursive: true });
      }
      writeFileSync(join(root, pack), 'delegation: [');
      const broken = await runPolicyChangeGate([pack], root);
      ctx.recorder.event('cos.policy.broken', { exitCode: broken.exitCode });
      deepStrictEqual(broken.exitCode, 2);
      deepStrictEqual(broken.results.map(r => r.receipt?.verdict), ['error', 'error']);
      for (const r of broken.results) match(r.receipt?.reason ?? '', /flow sequence/i);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'COS rollback policy evidence failed');
    }
  },
}];
