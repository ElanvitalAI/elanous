// #47666 changed only the scene body. No scene ID was added to the diff.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import { parseFocused } from '../../../land-graph/receipt-evidence.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-SCENE-ONLY-NO-FOCUSED-PROOF',
  title: 'A scene body change runs its pack without a sibling Bun test',
  async run(ctx) {
    const cwd = mkdtempSync(join(ctx.universeRoot, 'desk-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const put = (path: string, body: string) => {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), body + '\n');
    };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'SimKit');
    git('config', 'user.email', 'simkit@example.invalid');
    const scene = 'src/ux-sim/sim-world/judge/review-route-engine-args.ts';
    put(scene, 'export const model = "old";');
    put('src/ux-sim/worlds/packs/judge/review-route-engine-args.yaml',
      'schema: 1\nworld: judge\nscenarios:\n  - id: REVIEW-ROUTE-ENGINE-ARGS\n    module: ' + scene);
    put('scripts/ci-typecheck-changed.ts', 'process.exit(0);');
    put('bin/elanous.mjs', `
      if (process.argv.slice(2).join(' ') !== 'sim run judge/review-route-engine-args --json') process.exit(2);
      if (process.env.SIM_DEVICE === 'empty') process.exit(0);
      const red = process.env.SIM_DEVICE === 'red';
      console.log(JSON.stringify({schema:'simkit-receipt@1', verdict:red?'red':'green',
        totals:{pass:red?0:2, failures:red?2:0}}));
      process.exit(red ? 1 : 0);`);
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    put(scene, 'export const model = "catalog";');
    git('add', '-A');
    git('commit', '-qm', 'scene body only');
    for (const device of ['green', 'red', 'empty', 'sibling']) {
      // A test named like the scene file runs after the scene and does not replace it (AFFECTED-TESTS-THROUGH-SCENES, 12-23).
      if (device === 'sibling') put('src/ux-sim/sim-world/judge/review-route-engine-args.test.ts', 'throw new Error("the sibling test is red");');
      const red = device === 'red' || device === 'empty';
      const result = spawnSync(process.execPath, ['-e', buildPregateLightScript()], {
        cwd, encoding: 'utf8', env: { ...process.env, SIM_DEVICE: device },
      });
      const row = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(result.stdout);
      if (!row?.[1]) return { ok: false, reason: 'Missing desk receipt', diff: result.stderr };
      const { grade, focused, focusedRaw, failure, steps } = JSON.parse(row[1]);
      const observed = [result.status, grade, focused, failure, steps.map((s: {name: string; exit: number}) => [s.name, s.exit]), parseFocused(focusedRaw)];
      ctx.recorder.event('desk.scene-only', { device, observed });
      const expected = device === 'sibling' ? [1, 'L2', ['judge/review-route-engine-args', 'src/ux-sim/sim-world/judge/review-route-engine-args.test.ts'], 'focused',
        [['diff-check', 0], ['focused-sim', 0], ['focused', 1], ['changed-tsc', 0], ['public-imports', 0]], { pass: 0, fail: 1 }] : [red ? 1 : 0, 'L2', ['judge/review-route-engine-args'], red ? 'focused' : null,
        [['diff-check', 0], ['focused', red ? 1 : 0], ['changed-tsc', 0], ['public-imports', 0]], red ? { pass: 0, fail: device === 'empty' ? 1 : 2 } : { pass: 2, fail: 0 }];
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return { ok: false, reason: 'Scene focused evidence mismatch', diff: JSON.stringify(observed) };
      }
    }
    return { ok: true };
  },
}];
