import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { simWorldScenarios } from './real-road-plugin-internal-jobs-leave-rest-w3.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';

test('the real plugin list scene remains green when run twice in the same isolated root', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'plugin-internal-jobs-'));
  const previousBase = process.env.ELANOUS_SIMKIT_PORT_BASE;
  const previousCount = process.env.ELANOUS_SIMKIT_PORT_COUNT;
  try {
    const socket = createServer();
    await new Promise<void>((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
    const address = socket.address();
    if (!address || typeof address === 'string') throw new Error('Could not allocate a test port');
    process.env.ELANOUS_SIMKIT_PORT_BASE = String(address.port);
    process.env.ELANOUS_SIMKIT_PORT_COUNT = '1';
    await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    const ctx = { universeRoot, seed: 1, engine: 'graph', recorder: { event() {} } } as never;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (previousBase === undefined) delete process.env.ELANOUS_SIMKIT_PORT_BASE; else process.env.ELANOUS_SIMKIT_PORT_BASE = previousBase;
    if (previousCount === undefined) delete process.env.ELANOUS_SIMKIT_PORT_COUNT; else process.env.ELANOUS_SIMKIT_PORT_COUNT = previousCount;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('the scene launcher does not reuse provenance from a different parent root', () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-child-other-source-'));
  try {
    const bin = join(root, 'child.js');
    writeFileSync(bin, 'console.log(JSON.stringify([process.env.ELANOUS_STATE_DIR, process.env.ELANOUS_STATE_DIR_SOURCE]));');
    const child = spawnElanousSync(['plugin', 'list', '--json'], {
      bin, stateDir: root, encoding: 'utf8',
      env: { ...process.env, ELANOUS_STATE_DIR: join(root, 'other'), ELANOUS_STATE_DIR_SOURCE: 'derived' },
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    expect(child.stderr).toBe('');
    expect(JSON.parse(String(child.stdout))).toEqual([root, 'explicit']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the scene launcher preserves a child failure instead of reporting success', () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-child-failure-'));
  try {
    const bin = join(root, 'child.js');
    writeFileSync(bin, "console.error('plugin list failed'); process.exit(7);");
    const child = spawnElanousSync(['plugin', 'list', '--json'], { bin, stateDir: root, encoding: 'utf8' });
    expect(child.status).toBe(7);
    expect(child.stdout).toBe('');
    expect(String(child.stderr).trim()).toBe('plugin list failed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the scene launcher preserves the isolated child root and its provenance', () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-child-source-'));
  try {
    const bin = join(root, 'child.js');
    writeFileSync(bin, 'console.log(JSON.stringify([process.env.ELANOUS_STATE_DIR, process.env.ELANOUS_STATE_DIR_SOURCE]));');
    const child = spawnElanousSync(['plugin', 'list', '--json'], {
      bin, stateDir: root, encoding: 'utf8',
      env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'derived' },
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    expect(child.stderr).toBe('');
    expect(JSON.parse(String(child.stdout))).toEqual([root, 'derived']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
