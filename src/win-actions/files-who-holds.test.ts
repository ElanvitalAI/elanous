import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { discover, runAction } from './run.js';
import { simWorldScenarios } from '../ux-sim/sim-world/desktop/who-holds-this-file.js';

const root = resolve(import.meta.dir, '../..');

test('who-holds is a read action and sends the path over stdin', async () => {
  const action = discover(root).actions.find(row => row.name === 'files.who-holds');
  expect(action?.kind).toBe('read');
  const path = 'C:\\People\\private book.xlsx';
  const result = await runAction('files.who-holds', { path }, { root, log: () => {}, spawn: (_file, args, _env, input) => {
    expect(args.join(' ')).not.toContain(path);
    expect(JSON.parse(input)).toEqual({ path });
    return { status: 0, stdout: JSON.stringify({ ok: false, error: { code: 'unavailable', message: 'Windows unavailable' } }) };
  } });
  expect(result.ok).toBe(false);
});

test('who-holds script returns structured errors for invalid and missing paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'who-holds-'));
  try {
    const script = join(root, 'scripts/win-actions/files-who-holds.ps1');
    for (const input of [{}, { path: join(dir, 'missing.xlsx') }, { path: dir }]) {
      const child = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', script], { input: JSON.stringify(input), encoding: 'utf8' });
      expect(child.status).toBe(0);
      const result = JSON.parse(child.stdout);
      expect(result.ok).toBe(false);
      expect(result.error.code).toBe('who-holds-failed');
      expect(result.error.message).toBeTruthy();
    }
    if (process.platform !== 'win32') {
      const file = join(dir, 'book.xlsx');
      writeFileSync(file, '');
      const child = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', script], { input: JSON.stringify({ path: file }), encoding: 'utf8' });
      expect(JSON.parse(child.stdout).ok).toBe(false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('who-holds scene isolates the simulated holder from the host environment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'who-holds-scene-'));
  const previous = process.env.SIM_NO_HOLDER;
  try {
    process.env.SIM_NO_HOLDER = '1';
    const context = { universeRoot: dir, recorder: { event() {} } } as unknown as import('../ux-sim/sim-world/types.js').SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
  } finally {
    if (previous === undefined) delete process.env.SIM_NO_HOLDER; else process.env.SIM_NO_HOLDER = previous;
    rmSync(dir, { recursive: true, force: true });
  }
// source: #66786 — the scene invokes PowerShell for each real action call.
}, 120_000);

test('who-holds reads the actual workbook owner sidecar name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'who-holds-owner-'));
  try {
    const fixture = join(root, 'src/ux-sim/worlds/fixtures/who-holds-this-file');
    const lib = join(dir, 'rstrtmgr.dll.so');
    const built = spawnSync('gcc', ['-shared', '-fPIC', join(fixture, 'restart-manager.c'), '-o', lib], { encoding: 'utf8' });
    expect(built.status).toBe(0);
    const child = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(fixture, 'bootstrap.ps1'), join(root, 'scripts/win-actions/files-who-holds.ps1')], {
      env: { ...process.env, LD_LIBRARY_PATH: dir },
      input: JSON.stringify({ path: '\\\\server\\share\\Budget.xlsx' }), encoding: 'utf8',
    });
    expect(child.status).toBe(0);
    const result = JSON.parse(child.stdout);
    expect(result.ok).toBe(true);
    expect(result.result.owner).toBe('Alice');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
