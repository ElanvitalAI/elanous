import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../sim-world/kernel.js';
import { sceneChildTestCommand, sceneChildTestEnv } from './scene-child-test.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

test('scene child test runs with the bun running the scene, not a PATH lookup', () => {
  const cmd = sceneChildTestCommand(['--test-name-pattern', 'x', 'a.test.ts']);
  expect(cmd).toEqual([process.execPath, 'test', '--test-name-pattern', 'x', 'a.test.ts']);
  expect(cmd[0]).not.toBe('bun');
});

test('scene child env keeps the run isolation and drops ELANOUS_CONFIG_DIR (config follows ELANOUS_STATE_DIR)', () => {
  const env = sceneChildTestEnv({
    ELANOUS_STATE_DIR: '/tmp/run/state',
    ELANOUS_CONFIG_DIR: '/tmp/run/config',
    TMPDIR: '/tmp/run/tmp',
    ELANOUS_SIMKIT_PORT_BASE: '44000',
    PATH: '/usr/bin',
    UNSET: undefined,
  });
  expect(env).toEqual({ ELANOUS_STATE_DIR: '/tmp/run/state', TMPDIR: '/tmp/run/tmp', ELANOUS_SIMKIT_PORT_BASE: '44000', PATH: '/usr/bin' });
});

test('a failing `bun` first on PATH (an offload shim) is never invoked by DESIGN-THEME-TOKENS-3', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-child-shim-'));
  temps.push(dir);
  const marker = join(dir, 'shim-called');
  const shim = join(dir, 'bun');
  writeFileSync(shim, `#!/bin/sh\ntouch '${marker}'\necho 'shim: refused' >&2\nexit 75\n`);
  chmodSync(shim, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${dir}:${previousPath ?? ''}`;
  try {
    const worlds = resolve(import.meta.dir, '../worlds');
    const { rows } = await runSimWorldPackInProcess({
      world: 'desktop', seed: 1, engine: 'legacy', only: 'DESIGN-THEME-TOKENS-3', runDir: join(dir, 'run'), packRoot: worlds,
      expectFile: join(worlds, 'expect', 'desktop', 'design-theme-tokens-universe.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: 'DESIGN-THEME-TOKENS-3', verdict: 'pass' })]);
    expect(existsSync(marker)).toBe(false);
  } finally {
    process.env.PATH = previousPath;
  }
}, 120_000);
