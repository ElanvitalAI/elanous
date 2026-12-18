import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { replay } from '../desktop/rtcu-real-machine-spike.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-AUTO-CAPTURE-WINDOWS-LIVE',
  title: 'Windows capture fails closed and masks physical pixels at both scales',
  async run(ctx) {
    // The Windows doubles execute uia_runner.py, including the blocked COM
    // apartment, and inspect every image write before the temporary run closes.
    const root = ctx.universeRoot;
    const device = spawnSync('python3', ['-B', resolve(import.meta.dir, '../../../../scripts/win-scenario/test_uia_runner.py'),
      'RunnerTest.test_elangram_physical_pixels', 'RunnerTest.test_expect_fails_on_second_dialog_child',
      'RunnerTest.test_cross_process_dialog_requires_shared_root_owner',
      'RunnerTest.test_failure_snapshot_distinguishes_capture_errors_from_uia_frozen',
      'RunnerTest.test_watchdog_frozen_uia_stores_metadata_only'],
    { cwd: root, env: { ...process.env, TMPDIR: root }, encoding: 'utf8', timeout: 30000 });
    assert.equal(device.status, 0, device.error?.message ?? device.stderr);
    ctx.recorder.event('windows.capture', { scales: [100, 150], unrelatedWslFailures: 0, originalWrites: 0 });

    // Freeze after a good step so that selecting the last available image
    // instead of the final step would expose a stale screenshot.
    const input = replay(root, 206, [
      JSON.stringify({ id: 'install', result: 'pass', ms: 50,
        sha256: '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e',
        install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 40 } }),
      JSON.stringify({ id: 'first-window', result: 'timeout', ms: 2000, new_only: false }),
    ]);
    let dir = '';
    const result = await runScenario({ ...input, capture: true, transport(alias, folder) {
      dir = folder;
      const remote = input.transport(alias, folder);
      return { ...remote, async fetch(files) {
        if (!files.includes('timeline.json')) return remote.fetch(files);
        writeFileSync(join(folder, 'timeline.json'), JSON.stringify({ complete: false, steps: [
          { id: 'install', start_ms: 0, end_ms: 50, frames: [1, 1], masks: [] },
          { id: 'first-window', start_ms: 50, end_ms: 2050, frames: null, masks: [],
            snapshot_source: 'none', snapshot_reason: 'uia-frozen', snapshot_ms: 5050 },
        ] }));
      } };
    } });
    assert.deepEqual([result.result, result.reason, result.recording, result.lastFrame], ['fail', 'timeout', 'uia-frozen', undefined]);
    const log = JSON.parse(readFileSync(join(dir, 'steps.json'), 'utf8'));
    assert.equal(log.lastFrame, undefined);
    assert.equal(log.summary[1], 'first-window timeout - 2000ms new_only=false');
    assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.png')), ['install.png']);
    const final = JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8')).steps[1];
    assert.deepEqual([final.snapshot_source, final.snapshot_reason, final.snapshot_ms, final.frames], ['none', 'uia-frozen', 5050, null]);
    ctx.recorder.event('windows.freeze', { reason: final.snapshot_reason, ms: final.snapshot_ms, summary: log.summary[1] });
    return { ok: true };
  },
}];
