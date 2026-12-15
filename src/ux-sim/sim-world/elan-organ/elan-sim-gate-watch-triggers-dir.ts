import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runPolicyChangeGate } from '../../elan-sim/policy-change-gate.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import type { SimWorldScenario } from '../types.js';

const BRD_TRIGGER = 'graphs/triggers/brd-agent.yaml';
const UNRELATED_TRIGGER = 'graphs/triggers/autopsy-agent.yaml';
const BRD_SCENE = 'BRD-TRIGGER-STARVATION';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-GATE-WATCH-TRIGGERS-DIR',
  title: 'Pregate runs the mapped ELAN scene for a trigger-only diff',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'trigger-checkout');
    mkdirSync(root, { recursive: true });
    for (const path of [
      'graphs/loop-agents/brd',
      'graphs/policies',
      'graphs/triggers',
      `src/ux-sim/elan-sim/scenes/brd/${BRD_SCENE}.yaml`,
    ]) {
      cpSync(join(REPO_ROOT, path), join(root, path), { recursive: true });
    }

    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    git('add', '--all');
    const base = git('write-tree');
    const pregate = join(REPO_ROOT, 'seat-state/RES/tools/pregate.py');

    async function runTriggerDiff(trigger: string) {
      git('read-tree', '--reset', '-u', base);
      appendFileSync(join(root, trigger), '\n# Trigger-only edit for the pregate simulation\n');
      git('add', '--', trigger);
      const head = git('write-tree');
      const paths: string[] = JSON.parse(execFileSync('python3', [
        '-c',
        "import json, runpy, sys; print(json.dumps(runpy.run_path(sys.argv[1])['elan_scene_changed_paths'](*sys.argv[2:])))",
        pregate, root, base, head,
      ], { encoding: 'utf8' }));
      const gate = await runPolicyChangeGate(paths, root);
      return {
        paths,
        exitCode: gate.exitCode,
        scenes: gate.results.map(({ receipt }) => [receipt?.scene, receipt?.verdict]),
        warnings: gate.warnings,
      };
    }

    const observed = {
      brd: await runTriggerDiff(BRD_TRIGGER),
      unrelated: await runTriggerDiff(UNRELATED_TRIGGER),
    };
    const expected = {
      brd: { paths: [BRD_TRIGGER], exitCode: 0, scenes: [[BRD_SCENE, 'pass']], warnings: [] },
      unrelated: { paths: [UNRELATED_TRIGGER], exitCode: 0, scenes: [], warnings: [] },
    };
    ctx.recorder.event('trigger-change-gate', observed);
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
  },
}];
