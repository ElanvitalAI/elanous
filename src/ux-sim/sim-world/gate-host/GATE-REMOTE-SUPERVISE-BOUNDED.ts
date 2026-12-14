import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const policy = (parse(readFileSync(join(import.meta.dir, '../../../self-implement/gate-remote-supervise.policy.yaml'), 'utf8')) as {
  test: { integration_test_path: string; scene_watchdog_ms: number; expected_tests: number };
}).test;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-REMOTE-SUPERVISE-BOUNDED',
  title: 'Real remote supervisor bounds cleanup across failure and reparenting',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', policy.integration_test_path], {
      cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: policy.scene_watchdog_ms,
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    ctx.recorder.event('gate.remote.supervisor', { status: result.status, output });
    if (result.error || result.status !== 0 || !output.includes(`${policy.expected_tests} pass`)) {
      return { ok: false, reason: 'real supervisor regression failed', diff: `${result.error ?? ''}\n${output}` };
    }
    return { ok: true };
  },
}];
