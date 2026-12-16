import { test, expect } from 'bun:test';
import { runReleaseLandGate } from '../release-build.js';

test('land gate runs release bundle and daemon port gate', () => {
  const commands: string[][] = [];
  runReleaseLandGate((args) => { commands.push(args); return { status: 0 }; });
  expect(commands).toEqual([['build', 'src/index.ts', '--outdir', 'dist', '--target', 'bun', '--external', 'ffmpeg-static'], ['build', 'src/els/proc-cwd-worker.ts', '--outdir', 'dist', '--target', 'bun'], ['run', 'scripts/ci-daemon-port-gate.ts']]);
});

test('bundle and port failures cannot pass', () => {
  for (const failed of [0, 1, 2]) {
    let count = 0;
    expect(() => runReleaseLandGate(() => ({ status: count++ === failed ? 1 : 0 }))).toThrow('release land gate failed');
  }
  expect(() => runReleaseLandGate(() => ({ status: null, error: new Error('unmeasured') }))).toThrow('unmeasured');
});

test('installed checkout passes the release and port gates', () => {
  runReleaseLandGate();
}, 240_000);
