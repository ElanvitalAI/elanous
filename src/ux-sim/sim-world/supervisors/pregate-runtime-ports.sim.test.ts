import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('pregate worker keeps PR identity across a main merge and launcher withholds private details', () => {
  const cwd = fileURLToPath(new URL('../../../../seat-state/RES/tools/', import.meta.url));
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'test_pregate_runtime_ports',
    'test_pregate_ratchet_main_baseline.WorkerRatchetBaselineScene.test_red_main_unrelated_pr_passes'],
  { cwd, encoding: 'utf8' });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
});
