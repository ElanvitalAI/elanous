// The two reported scene type errors must not return, even when unrelated main diagnostics exist.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const files = [
  'src/ux-sim/sim-world/land/land-one-bad-pr-keeps-train.ts',
  'src/ux-sim/sim-world/supervisors/SWEEP-OPENS-FEW-GOALS.ts',
];
// These are separate existing main errors, not the errors this cell repairs. Unknown errors fail closed.
const unrelated = [
  'src/agent-substrate/self-review-cli.ts(6753,92): error TS2551:',
  'src/display/coordinator.ts(2504,40): error TS2871:',
  'src/loop-agent/v3/scale-dispatch-work.ts(13,23): error TS2345:',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-7D2EAAACA11A-PROOF',
  title: 'The reported main type errors stay repaired',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    mkdirSync(ctx.universeRoot, { recursive: true });
    const modules = join(ctx.universeRoot, 'node_modules');
    if (!existsSync(modules)) symlinkSync(join(root, 'node_modules'), modules, 'dir');
    const config = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      compilerOptions: { noEmit: true },
      files: files.map(file => join(root, file)),
      include: [],
    }));
    const check = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', config, '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
    });
    if (check.error || check.signal || check.status === null) {
      const reason = `type checker did not complete: ${check.error?.message ?? check.signal ?? 'unknown'}`;
      return { ok: false, diff: reason };
    }
    const output = check.stdout + check.stderr;
    const diagnostics = output.split('\n').filter(line => /error TS\d+:/.test(line));
    const target = diagnostics.filter(line => files.some(file => line.includes(file)));
    const unexpected = diagnostics.filter(line => !unrelated.some(prefix => line.startsWith(prefix)));
    const complete = (check.status === 0 && output.trim() === '') || (check.status === 1 && diagnostics.length > 0);
    ctx.recorder.event('type-diagnostics', { status: check.status, diagnostics, target, unexpected });
    if (!complete || target.length !== 0 || unexpected.length !== 0) {
      return { ok: false, diff: `type-check status ${check.status}; target=${target.join(' | ')}; unexpected=${unexpected.join(' | ')}; output=${output}` };
    }
    return { ok: true };
  },
}];
