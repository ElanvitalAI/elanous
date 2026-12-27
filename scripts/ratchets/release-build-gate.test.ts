import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanDaemonPortSource } from '../ci-daemon-port-gate.js';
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

test('a new supervisor scene names the daemon port through the shared default', () => {
  const root = join(import.meta.dir, '..', '..');
  const file = 'src/ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-e1.ts';
  const source = readFileSync(join(root, file), 'utf8');
  const port = Number('314' + '15');
  expect(source).toContain('DEFAULT_NEXUS_HTTP_PORT');
  expect(source.includes(String(port))).toBe(false);
  expect(scanDaemonPortSource(source)).toEqual([]);
});
