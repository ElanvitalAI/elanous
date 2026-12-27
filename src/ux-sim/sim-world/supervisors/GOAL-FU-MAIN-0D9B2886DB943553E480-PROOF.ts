import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario = 'FAIL-STRUCT-9894575C24FB63230820-799';
const source = 'src/ux-sim/sim-world/ops/fail-struct-9894575c24fb63230820-799.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0D9B2886DB943553E480-PROOF',
  title: 'B-SHARD recovery runs the scene and its unfixed control',
  async run(ctx) {
    const run = await runSimWorldPackInProcess({
      world: 'ops', seed: ctx.seed, engine: ctx.engine, only: scenario,
      runDir: join(ctx.universeRoot, 'repaired'), packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/ops/fail-struct-9894575c24fb63230820-799.json'), expectBaseFile: null,
    });
    const rows = run.rows.map(row => [row.scenario, row.engine, row.actual, row.verdict]);
    ctx.recorder.event('repaired.scene', { rows });
    if (JSON.stringify(rows) !== JSON.stringify([[scenario, ctx.engine, 'pass', 'pass']])) {
      return simWorldFailure(`Repaired scene did not pass: ${JSON.stringify(rows)}`);
    }

    // Remove only the repair from a temporary copy; all product imports remain the real ones.
    const input = readFileSync(join(repo, source), 'utf8');
    const evidence = "gate_mirror: 'ok', gate_mirror_main: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', gate_mirror_main_epoch: '1000', gate_mirror_now: '1001',\n    gate_runtime:";
    const context = "}, policy, 0, null, { hqVersion: null, maxPatchLag: 0, mirrorMaxMainAgeS: 14400 });";
    if (input.split(evidence).length !== 2 || input.split(context).length !== 2) {
      return simWorldFailure('Cannot construct the exact unfixed control from this checkout');
    }
    const control = input.replace(evidence, "gate_mirror: 'ok', gate_runtime:")
      .replace(context, '}, policy, 0);')
      .replaceAll("'../../../kit/", `'${join(repo, 'src/kit')}/`)
      .replace("'../types.js'", `'${join(repo, 'src/ux-sim/sim-world/types.js')}'`);
    const dir = join(ctx.universeRoot, 'unfixed');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'scenario.ts'), control);
    writeFileSync(join(dir, 'run.ts'), `import { simWorldScenarios } from './scenario.ts';\nawait simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(join(dir, 'state'))}, recorder: { event() {} } } as any);\n`);
    const result = spawnSync(process.execPath, [join(dir, 'run.ts')], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('unfixed.scene', { status: result.status, signal: result.signal, assertion: output.includes('AssertionError') });
    if (result.error || result.signal || result.status !== 1 || !output.includes('AssertionError') || !output.includes('aws11') || !output.includes('deepStrictEqual')) {
      return simWorldFailure(`Unfixed control did not reproduce the placement assertion: ${output.slice(-3000)} ${result.error ?? ''}`);
    }
    // This proves the checked-out revision. A run on main after landing must be recorded separately.
    ctx.recorder.event('main.after-landing', { measured: false, reason: 'This scene runs the current checkout; main must run it after landing.' });
    return { ok: true };
  },
}];
