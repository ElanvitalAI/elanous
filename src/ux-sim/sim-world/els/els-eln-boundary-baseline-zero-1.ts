import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-ELN-BOUNDARY-BASELINE-ZERO-1',
  title: 'Public client recording protocol preserves runtime behavior',
  async run(ctx) {
    const test = spawnSync(process.execPath, ['test', resolve(import.meta.dir, '../../../els/recording-protocol.test.ts')], { encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH, HOME: ctx.universeRoot, TMPDIR: '/tmp', NODE_ENV: 'test' } });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    const observed = output.split('\n').find((line) => line.startsWith('RECORDING_CONTRACT '));
    const expected = 'RECORDING_CONTRACT {"start":0,"startTransport":"answered","runtimeStatus":"stopped","encoder":"asciicast","frameCount":1,"framePresent":true,"stop":0,"stopTransport":"answered","sameId":true,"savedFrame":true,"forgotten":true}';
    ctx.recorder.event('recording-contract', { exitCode: test.status, observed: observed ?? null });
    if (test.status !== 0 || observed !== expected || !output.includes('1 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `expected ${expected}; observed ${observed ?? 'missing'}; exit ${test.status}; ${output.slice(-2000).replace(/\n/g, ' | ')}`, reason: 'recording protocol contract failed' };
    }
    return { ok: true };
  },
}];
