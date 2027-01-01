import { expect, test } from 'bun:test';
import { discover, runAction } from './run.js';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('disk.look is a read action and passes its input over stdin', async () => {
  const root = process.cwd();
  const found = discover(root);
  expect(found.errors).toEqual([]);
  expect(found.actions.find(action => action.name === 'disk.look')).toMatchObject({
    kind: 'read', run: { ps: 'scripts/win-actions/disk.ps1' },
  });
  let observedArgs: string[] = [];
  let observedInput = '';
  const result = await runAction('disk.look', { timeLimitSeconds: 7 }, {
    root,
    log: () => {},
    spawn: (_file, args, _env, input) => {
      observedArgs = args;
      observedInput = input;
      return { status: 0, stdout: '{"ok":true,"result":{"folders":[],"files":[],"notLookedAt":[]}}' };
    },
  });
  expect(observedInput).toBe('{"timeLimitSeconds":7}');
  expect(observedArgs).not.toContain('7');
  expect(result.ok).toBe(true);
});

test('disk.look fails closed on a missing or malformed JSON result envelope', async () => {
  for (const stdout of ['null', '{}', '{"ok":"true","result":{}}', '{"ok":true}', '{"ok":false}']) {
    await expect(runAction('disk.look', {}, {
      root: process.cwd(), log: () => {}, spawn: () => ({ status: 0, stdout }),
    })).rejects.toThrow('invalid JSON result envelope');
  }
  const failed = await runAction('disk.look', {}, {
    root: process.cwd(), log: () => {},
    spawn: () => ({ status: 0, stdout: '{"ok":false,"error":{"code":"unreadable","message":"Cannot read profile"}}' }),
  });
  expect(failed.ok).toBe(false);
});

const pwsh = process.env.DISK_TEST_PWSH;
(pwsh && process.platform !== 'win32' ? test : test.skip)('disk.look flags only files that are both large and old', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'disk-old-test-'));
  try {
    const profile = join(fixture, 'profile');
    mkdirSync(profile);
    const oldLarge = join(profile, 'old-large.dat');
    const newLarge = join(profile, 'new-large.dat');
    const oldSmall = join(profile, 'old-small.dat');
    for (const path of [oldLarge, newLarge, oldSmall]) writeFileSync(path, 'x');
    truncateSync(oldLarge, 1073741824);
    truncateSync(newLarge, 1073741825);
    const old = new Date('2000-01-01T00:00:00Z');
    utimesSync(oldLarge, old, old); utimesSync(oldSmall, old, old);
    const response = await runAction('disk.look', {}, {
      root: process.cwd(), log: () => {},
      spawn: (_file, args, env, input) => spawnSync(pwsh!, args, {
        env: { ...env, HOME: profile, XDG_CONFIG_HOME: fixture, XDG_CACHE_HOME: fixture, XDG_DATA_HOME: fixture, POWERSHELL_TELEMETRY_OPTOUT: '1' }, input, encoding: 'utf8',
      }),
    });
    expect(response.ok).toBe(true);
    const payload = response.result as { result: { files: Array<{ path: string; largeOld: boolean }> } };
    expect(payload.result.files.find(file => file.path === oldLarge)?.largeOld).toBe(true);
    expect(payload.result.files.find(file => file.path === newLarge)?.largeOld).toBe(false);
    expect(payload.result.files.find(file => file.path === oldSmall)?.largeOld).toBe(false);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
(pwsh && process.platform !== 'win32' ? test : test.skip)('disk.look reports unfinished hashing when the time limit expires', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'disk-hash-timeout-'));
  try {
    const profile = join(fixture, 'profile');
    mkdirSync(profile);
    for (const name of ['a.bin', 'b.bin']) {
      const file = join(profile, name);
      writeFileSync(file, 'x');
      truncateSync(file, 2147483648);
    }
    const response = await runAction('disk.look', { timeLimitSeconds: 0.1 }, {
      root: process.cwd(), log: () => {},
      spawn: (_file, args, env, input) => spawnSync(pwsh!, args, {
        // source: #66867 — bound the external PowerShell process.
        env: { ...env, HOME: profile, XDG_CONFIG_HOME: fixture, XDG_CACHE_HOME: fixture, XDG_DATA_HOME: fixture, POWERSHELL_TELEMETRY_OPTOUT: '1' }, input, encoding: 'utf8', timeout: 5000,
      }),
    });
    expect(response.ok).toBe(true);
    const payload = response.result as { result: { notLookedAt: Array<{ path: string; reason: string }> } };
    expect(payload.result.notLookedAt).toContainEqual({ path: join(profile, 'a.bin'), reason: 'duplicate check time limit' });
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
(pwsh && process.platform !== 'win32' ? test : test.skip)('disk.look scans a profile without following links', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'disk-look-test-'));
  try {
    const profile = join(fixture, 'profile');
    mkdirSync(join(profile, 'Downloads'), { recursive: true });
    mkdirSync(join(profile, 'Documents'));
    writeFileSync(join(profile, 'Downloads', 'large.tmp'), '123456');
    writeFileSync(join(profile, 'Documents', 'small.txt'), 'abc');
    writeFileSync(join(profile, 'Documents', 'copy.txt'), '123456');
    writeFileSync(join(profile, 'Documents', 'different.txt'), 'abcdef');
    symlinkSync(join(profile, 'Documents'), join(profile, 'linked'));
    mkdirSync(join(profile, 'private'));
    chmodSync(join(profile, 'private'), 0);
    const response = await runAction('disk.look', {}, {
      root: process.cwd(), log: () => {},
      spawn: (_file, args, env, input) => spawnSync(pwsh!, args, {
        env: { ...env, HOME: profile, XDG_CONFIG_HOME: fixture, XDG_CACHE_HOME: fixture, XDG_DATA_HOME: fixture, POWERSHELL_TELEMETRY_OPTOUT: '1' },
        input, encoding: 'utf8',
      }),
    });
    expect(response.ok).toBe(true);
    const payload = response.result as { ok: boolean; result: { files: Array<{ path: string; bytes: number; download: boolean; temporary: boolean; duplicate: boolean | null }>; folders: Array<{ path: string; bytes: number }>; notLookedAt: Array<{ path: string; reason: string }> } };
    expect(payload.ok).toBe(true);
    expect(payload.result.files.find(f => f.path === join(profile, 'Downloads', 'large.tmp'))).toMatchObject({ bytes: 6, download: true, temporary: true });
    expect(payload.result.folders.find(f => f.path === profile)).toMatchObject({ bytes: 21 });
    expect(payload.result.files.find(f => f.path === join(profile, 'Downloads', 'large.tmp'))?.duplicate).toBe(true);
    expect(payload.result.files.find(f => f.path === join(profile, 'Documents', 'copy.txt'))?.duplicate).toBe(true);
    expect(payload.result.files.find(f => f.path === join(profile, 'Documents', 'different.txt'))?.duplicate).toBeNull();
    expect(payload.result.notLookedAt).toContainEqual({ path: join(profile, 'linked'), reason: 'link not followed' });
    expect(payload.result.notLookedAt).toContainEqual({ path: join(profile, 'private'), reason: 'unreadable' });
    expect(payload.result.folders.find(f => f.path === join(profile, 'private'))).toBeUndefined();
    expect(payload.result.folders.find(f => f.path === profile)).toMatchObject({ complete: false });
    const timed = await runAction('disk.look', { timeLimitSeconds: 0.000000001 }, {
      root: process.cwd(), log: () => {},
      spawn: (_file, args, env, input) => spawnSync(pwsh!, args, {
        env: { ...env, HOME: profile, XDG_CONFIG_HOME: fixture, XDG_CACHE_HOME: fixture, XDG_DATA_HOME: fixture, POWERSHELL_TELEMETRY_OPTOUT: '1' }, input, encoding: 'utf8',
      }),
    });
    expect(timed.ok).toBe(true);
    const timedPayload = timed.result as { result: { folders: unknown[]; complete: boolean; notLookedAt: Array<{ path: string; reason: string }> } };
    expect(timedPayload.result.complete).toBe(false);
    expect(timedPayload.result.folders).toEqual([]);
    expect(timedPayload.result.notLookedAt).toContainEqual({ path: profile, reason: 'time limit' });
    const invalid = await runAction('disk.look', { timeLimitSeconds: 'NaN' }, {
      root: process.cwd(), log: () => {},
      spawn: (_file, args, env, input) => spawnSync(pwsh!, args, {
        env: { ...env, HOME: profile, XDG_CONFIG_HOME: fixture, XDG_CACHE_HOME: fixture, XDG_DATA_HOME: fixture, POWERSHELL_TELEMETRY_OPTOUT: '1' }, input, encoding: 'utf8',
      }),
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.result).toMatchObject({ ok: false, error: { code: 'disk_look_failed' } });
  } finally {
    const privateDir = join(fixture, 'profile', 'private');
    if (existsSync(privateDir)) chmodSync(privateDir, 0o700);
    rmSync(fixture, { recursive: true, force: true });
  }
});
