import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const policy = (parse(readFileSync(new URL('../../../self-implement/gate-remote-supervise.policy.yaml', import.meta.url), 'utf8')) as {
  test: { orphan_test_path: string; orphan_test_pattern: string; orphan_expected_tests: number; scene_watchdog_ms: number };
}).test;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REMOTE-GATE-SUPERVISOR-ORPHAN',
  title: 'Remote wall deadline survives a stopped supervisor shell',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', policy.orphan_test_path, '-t', policy.orphan_test_pattern], {
      cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot },
      encoding: 'utf8', timeout: policy.scene_watchdog_ms,
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    ctx.recorder.event('gate.remote.supervisor-orphan', { status: result.status, output });
    if (result.error || result.status !== 0 || !output.includes(`\n ${policy.orphan_expected_tests} pass\n`)) {
      return { ok: false, reason: 'remote supervisor timeout or refusal contract failed', diff: `${result.error ?? ''}\n${output}` };
    }
    return { ok: true };
  },
}];
