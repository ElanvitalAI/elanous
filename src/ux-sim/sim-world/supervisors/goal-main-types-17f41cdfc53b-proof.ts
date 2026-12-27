import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/ops/doctor-remedy-catalog.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/goal-elan-gap-run-doctor-445d1ec56bae45f8-proof.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-COMPANY-WIDE-COMMAND-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-VM-RESULT-ONLY-IMPORT-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/JUDGE-NO-ROWS-NO-SIGN.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-17F41CDFC53B-PROOF',
  title: 'The five scenario contexts satisfy the product reader contract',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'typecheck.json');
    writeFileSync(config, JSON.stringify({ extends: join(root, 'tsconfig.json'), compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] }, include: [], files: files.map(f => join(root, f)) }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', config, '--noEmit', '--pretty', 'false'], { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    if (result.error || result.signal || result.status === null) return simWorldFailure(`compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`, 'compiler-failed');
    const errors = output.split(/\r?\n/u).filter(line => files.some(file => line.startsWith(file + '(')) && line.includes('error TS'));
    if (errors.length) return simWorldFailure(errors.join(' | '), 'fixture-type-errors');
    if (result.status !== 0) return simWorldFailure(`compiler failed: ${output.slice(0, 2000)}`, 'compiler-failed');
    const read = productReader(ctx.universeRoot, ctx.recorder, new Set());
    let failure = '';
    try { read('missing-product-file'); } catch (error) { failure = error instanceof Error ? error.message : 'unknown'; }
    if (failure !== 'product file expected an existing file, observed "missing-product-file"') return simWorldFailure(`unexpected failed read: ${failure}`, 'read-failure');
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 1 });
    return { ok: true };
  },
}];
