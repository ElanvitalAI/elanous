import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { replay } from './rtcu-real-machine-spike.js';

// RunnerTest supplies Win32, COM and the clock. Its replay executes uia_runner.py
// as __main__. Pass its actual published step and recording to the TS collector.
const desktop = `
import json
from test_uia_runner import RunnerTest, Window

device = RunnerTest()
device.test_elangram_physical_pixels()
device.test_cross_process_dialog_requires_shared_root_owner()

writes = []
def display(user, grab, step):
    step["id"] = "first-window"
    def save(path, fmt):
        writes.append([call.args for call in device.screen.paste.call_args_list])
        device.screen.paste.reset_mock()
        path.write_bytes(b"frame")
    device.screen.save = save

window = Window(1, "Atelier", [Window(2, "Secret")], pid=9)
row = device.replay([], [window], capture=True, timing="blocked", block_locate=True,
                    frozen="hang", foreground=1, display=display, new_only=False, read="first-window")
print(json.dumps(dict(row=row, timeline=device.timeline, files=device.files, writes=writes)))
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-AUTO-CAPTURE-WINDOWS-FROZEN-UIA',
  title: 'A frozen Windows UIA watchdog publishes no final image or stale fallback',
  async run(ctx) {
    const root = ctx.universeRoot;
    const device = spawnSync('python3', ['-B', '-c', desktop], {
      cwd: resolve(import.meta.dir, '../../../../scripts/win-scenario'),
      env: { ...process.env, TMPDIR: root }, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(device.status, 0, device.error?.message ?? device.stderr);
    const { row, timeline, files, writes } = JSON.parse(device.stdout);
    assert.deepEqual(row, { id: 'first-window', result: 'timeout', ms: 2000, new_only: false });
    // Four pre-freeze ticks, each masked before persistence. No fifth write.
    const mask = ['black', [10, 20, 110, 120]];
    assert.deepEqual(writes, Array(4).fill([mask, mask]));
    assert.deepEqual(files, [1, 2, 3, 4].map(i => `frames/0000${i}.png`));
    assert.equal(timeline.complete, false);
    assert.equal(timeline.steps.length, 1);
    ctx.recorder.event('desktop.masked', { scales: [100, 150], frames: writes.length });

    // A verified install image makes a stale final-frame fallback observable.
    // Install finishes before the first recorder tick, preserving the UIA clock.
    const input = replay(root, 47707, [
      JSON.stringify({ id: 'install', result: 'pass', ms: 0,
        sha256: createHash('sha256').update('frame').digest('hex'),
        install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 0 } }),
      JSON.stringify(row),
    ]);
    timeline.steps.unshift({ id: 'install', start_ms: 0, end_ms: 0, frames: null, masks: [] });
    let dir = '';
    const result = await runScenario({ ...input, capture: true, transport(alias, folder) {
      dir = folder;
      const remote = input.transport(alias, folder);
      return { ...remote, async fetch(names) {
        if (!names.includes('timeline.json')) return remote.fetch(names);
        writeFileSync(join(folder, 'timeline.json'), JSON.stringify(timeline));
      } };
    } });
    assert.deepEqual([result.result, result.reason, result.recording], ['fail', 'timeout', 'uia-frozen']);
    if (result.lastFrame !== undefined) return simWorldFailure('Frozen UIA exposed an earlier step instead of clearing lastFrame');
    const log = JSON.parse(readFileSync(join(dir, 'steps.json'), 'utf8'));
    assert.equal(log.lastFrame, undefined);
    assert.deepEqual(log.rows[1], row);
    assert.equal(log.summary[1], 'first-window timeout - 2000ms new_only=false');
    assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.png')), ['install.png']);
    const final = JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8')).steps.at(-1);
    // The black placeholder is metadata only. The frame range belongs to earlier ticks.
    assert.deepEqual([final.id, final.frames, final.snapshot_source, final.snapshot_reason, final.snapshot_ms],
      ['first-window', [1, 4], 'none', 'uia-frozen', 2000]);
    ctx.recorder.event('desktop.freeze', { source: final.snapshot_source, reason: final.snapshot_reason,
      ms: final.snapshot_ms, summary: log.summary[1] });
    return { ok: true };
  },
}];
