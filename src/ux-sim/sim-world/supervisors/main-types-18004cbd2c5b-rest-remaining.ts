// Partial evidence: the original list of remaining diagnostics is not available in the checkout.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as delivered } from './goal-main-types-18004cbd2c5b-proof.js';
import { assertUnrelatedUnresolved } from '../land/GOAL-POST-LAND-CORE-49884-PROOF.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const targets = [
  'src/ux-sim/sim-world/supervisors/corefix-52038.ts',
  'src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-49884-PROOF.ts',
  'src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-50650-PROOF.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-18004CBD2C5B-REST-REMAINING',
  title: 'Previously delivered supervisor and land proofs remain typed and runnable',
  engines: ['graph'],
  async run(ctx) {
    const previous = delivered[0];
    if (!previous) return simWorldFailure('delivered proof is missing');
    const result = await previous.run(ctx);
    if (!result.ok) return simWorldFailure(`delivered proof failed: ${result.diff}`);

    const root = join(ctx.universeRoot, 'compiler');
    mkdirSync(root, { recursive: true });
    if (!existsSync(join(root, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
    const config = join(root, 'tsconfig.json');
    const runCompiler = (files: readonly string[]) => {
      writeFileSync(config, JSON.stringify({ extends: join(repo, 'tsconfig.json'), files, include: [] }));
      return spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--project', config, '--noEmit', '--pretty', 'false'], {
        cwd: repo, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
      });
    };
    const typed = runCompiler(targets.map(file => join(repo, file)));
    const output = `${typed.stdout ?? ''}${typed.stderr ?? ''}`;
    ctx.recorder.event('main-types.identified-files', { status: typed.status, output });
    if (typed.error || typed.signal || typed.status !== 0 || output.trim() !== '') {
      return simWorldFailure(`delivered files did not typecheck: ${typed.error?.message ?? typed.signal ?? typed.status}; ${output}`);
    }

    const input = join(ctx.universeRoot, 'synthetic-unrelated');
    recordFailure('synthetic unrelated failure', { kind: 'test', ref: 'synthetic', by: 'sim' }, input, 1800000000100);
    const row = failures(input)[0];
    if (!row || row.status !== 'new') return simWorldFailure('synthetic unrelated failure must remain new');
    assertUnrelatedUnresolved([row]);
    let rejected = false;
    try { assertUnrelatedUnresolved([{ ...row, status: 'closed' }]); } catch { rejected = true; }
    if (!rejected) return simWorldFailure('closed unrelated failure was not rejected');
    ctx.recorder.event('main-types.partial', { deliveredFiles: 3, diagnostics: 0, syntheticStatus: row.status, closedRejected: rejected });
    return { ok: true };
  },
}];
