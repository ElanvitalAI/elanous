import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { officeRestartProof } from './win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/supervisors/win-virtual-office-clones.ts';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-475E6BE7FDA26229F0C723C6-PROOF',
  title: 'Windows office scene satisfies the environment type',
  async run(ctx) {
    const check = spawnSync(resolve(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
      '--module', 'esnext', '--moduleResolution', 'bundler', target, 'types/next-process-env-mirror.d.ts',
    ], { cwd: repo, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
    const diagnostics = output.split('\n').filter(line => /^.+\(\d+,\d+\): error TS\d+:/.test(line));
    const targetDiagnostics = diagnostics.filter(line => line.includes(target));
    ctx.recorder.event('office.typecheck', { status: check.status, targetDiagnostics });
    if (check.error || check.signal || (check.status !== 0 && check.status !== 1) ||
        (check.status === 1 && diagnostics.length === 0) || targetDiagnostics.length) {
      return simWorldFailure(`office typecheck failed: ${check.error?.message ?? ''}\n${targetDiagnostics.join('\n')}`, 'office-typecheck');
    }
    const ok = await officeRestartProof(join(ctx.universeRoot, 'office'));
    ctx.recorder.event('office.restart', { ok });
    return ok ? { ok: true } : simWorldFailure('office restart proof failed', 'office-restart');
  },
}];
