import { spawnSync } from 'node:child_process';
import { resolve, win32 } from 'node:path';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { blockedReplay, framePath } from '../desktop/rtcu-auto-capture-docs-video.js';
import type { SimWorldScenario } from '../types.js';

// Render only the captured relative names as Windows paths. Keep real temporary file I/O native.
const replayPython = `
from pathlib import PureWindowsPath
import unittest
import test_uia_runner as runner

collect = runner.frame_paths
runner.frame_paths = lambda paths: collect(PureWindowsPath(*p.parts) for p in paths)
unittest.main(module=runner, argv=['replay', 'RunnerTest.test_capture',
    'RunnerTest.test_watchdog_frozen_uia_stores_metadata_only',
    'RunnerTest.test_watchdog_secure_desktop_preserves_only_safe_frames'])
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-WIN-PATH-SEP-ASSERT-PROOF',
  title: 'Windows capture paths preserve timeout frames and missing snapshots',
  async run(ctx) {
    for (const [source, expected] of [[undefined, 'no-wsl.png'], ['screen', 'install.png'], ['none', undefined]] as const) {
      const result = await runScenario(blockedReplay(ctx.universeRoot, source === undefined, source));
      const native = result.lastFrame;
      const windows = native && win32.normalize(native);
      ctx.recorder.event('timeout-frame', { source: source ?? 'truncated', frame: windows && win32.basename(windows) });
      for (const path of [native, windows]) {
        if (result.reason !== 'timeout' || (expected ? !framePath(path)?.endsWith('/' + expected) : path !== undefined)) {
          return { ok: false, reason: 'Unexpected timeout frame', diff: JSON.stringify({ expected, path, reason: result.reason }) };
        }
      }
    }
    const python = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', replayPython], {
      cwd: resolve(import.meta.dir, '../../../../scripts/win-scenario'), encoding: 'utf8',
    });
    ctx.recorder.event('uia-frame-paths', { status: python.status });
    if (python.status !== 0) return { ok: false, reason: 'UIA frame replay failed', diff: python.error?.message ?? python.stderr };
    return { ok: true };
  },
}];
