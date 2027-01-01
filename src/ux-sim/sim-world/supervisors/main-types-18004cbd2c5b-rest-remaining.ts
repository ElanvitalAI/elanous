// Partial evidence: the original list of remaining diagnostics is not available in the checkout.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { assertUnrelatedUnresolved } from '../land/GOAL-POST-LAND-CORE-49884-PROOF.js';
import { simWorldScenarios as deliveredScenes } from './goal-main-types-18004cbd2c5b-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const targets = [
  'src/ux-sim/sim-world/supervisors/corefix-52038.ts',
  'src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-49884-PROOF.ts',
  'src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-50650-PROOF.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-18004CBD2C5B-REST-REMAINING',
  title: 'Previously repaired supervisor and land type paths plus unrelated failures remain checked',
  engines: ['graph'],
  async run(ctx) {
    const delivered = deliveredScenes[0];
    if (!delivered) return simWorldFailure('delivered proof scene missing');
    const result = await delivered.run(ctx);
    if (!result.ok) return simWorldFailure('delivered proof failed', result.diff);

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

    {
      const root = join(ctx.universeRoot, 'remaining-synthetic');
      recordFailure('synthetic unrelated failure', { kind: 'test', ref: 'remaining-synthetic', by: 'sim' }, root, 1_800_000_000_200);
      const rows = failures(root);
      if (rows.length !== 1 || rows[0]?.status !== 'new') return simWorldFailure('synthetic failure must be recorded once as new');
      assertUnrelatedUnresolved(rows);
      let rejected = false;
      try { assertUnrelatedUnresolved([{ ...rows[0], status: 'closed' }]); } catch { rejected = true; }
      if (!rejected) return simWorldFailure('closed unrelated failure must be rejected');
    }

    {
      const input = join(ctx.universeRoot, 'synthetic-unrelated');
      recordFailure('synthetic unrelated failure', { kind: 'test', ref: 'synthetic', by: 'sim' }, input, 1800000000100);
      const row = failures(input)[0];
      if (!row || row.status !== 'new') return simWorldFailure('synthetic unrelated failure must remain new');
      assertUnrelatedUnresolved([row]);
      let rejected = false;
      try { assertUnrelatedUnresolved([{ ...row, status: 'closed' }]); } catch { rejected = true; }
      if (!rejected) return simWorldFailure('closed unrelated failure was not rejected');
      ctx.recorder.event('main-types.partial', { deliveredFiles: 3, diagnostics: 0, syntheticStatus: row.status, closedRejected: rejected });
    }

    return { ok: true };
  },
}];
