import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureWinUserPathDir, type WinUserPathKind } from '../../../platform/win-node-install.js';
import { scanUserPathWriters } from './win-onboard-user-path-expand-sz.js';

// Exercise the TypeScript door with only registry I/O and the Windows broadcast substituted.
// This does not claim to execute or verify the PowerShell registry implementation.
export function measureUserPathDoor(): void {
  const env = { USERPROFILE: 'C:\\Users\\scene', LOCALAPPDATA: 'C:\\Users\\scene\\AppData\\Local' };
  const dir = 'C:\\Users\\scene\\.local\\bin';
  function registry(initial: string, kind: WinUserPathKind, refuse = false) {
    let raw = initial;
    let storedKind = kind;
    let writes = 0;
    let broadcasts = 0;
    const deps = {
      env,
      // The registry-read transport supplies the OS response; it does not inspect the product script.
      run: () => ({ code: 0, stdout: `${storedKind}\n${raw}` }),
      setUserPath: (value: string, nextKind?: WinUserPathKind) => {
        if (refuse) return false;
        raw = value;
        storedKind = nextKind!;
        writes++;
        return true;
      },
      broadcastEnvChange: () => { broadcasts++; return true; },
    };
    return { deps, state: () => ({ raw, kind: storedKind, writes, broadcasts }) };
  }
  const original = '%USERPROFILE%\\bin;%LOCALAPPDATA%\\x';
  const expanded = registry(original, 'ExpandString');
  assert.equal(ensureWinUserPathDir(dir, expanded.deps).ok, true);
  assert.deepEqual(expanded.state(), { raw: `${dir};${original}`, kind: 'ExpandString', writes: 1, broadcasts: 1 });
  assert.equal(ensureWinUserPathDir(dir, expanded.deps).alreadyPresent, true);
  assert.equal(expanded.state().writes, 1);
  assert.equal(expanded.state().broadcasts, 1);

  const literal = '%USERPROFILE%\\.local\\bin';
  const sz = registry(literal, 'String');
  assert.equal(ensureWinUserPathDir(dir, sz.deps).updated, true);
  assert.deepEqual(sz.state(), { raw: `${dir};${literal}`, kind: 'String', writes: 1, broadcasts: 1 });

  const present = registry('%USERPROFILE%\\.LOCAL\\BIN\\', 'ExpandString');
  assert.equal(ensureWinUserPathDir(dir, present.deps).alreadyPresent, true);
  assert.equal(present.state().writes, 0);
  const locked = registry(original, 'ExpandString', true);
  const failure = ensureWinUserPathDir(dir, locked.deps);
  assert.equal(failure.ok, false);
  assert.equal(failure.error, 'could not write user PATH');
  assert.deepEqual(locked.state(), { raw: original, kind: 'ExpandString', writes: 0, broadcasts: 0 });
}

// E1's source-location requirement is explicitly a source scan, unlike the behavioral checks.
export function measureWriterScan(): void {
  const root = join(import.meta.dir, '../../../..');
  const result = spawnSync('git', ['ls-files', '-z', 'src', 'apps', 'scripts'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, 0, 'git ls-files');
  const files = result.stdout.split('\0').filter(Boolean);
  assert.deepEqual(scanUserPathWriters(files, file => readFileSync(join(root, file), 'utf8')), []);
  for (const file of ['src/new-writer.ts', 'apps/new-writer.ps1', 'scripts/new-writer.cmd']) {
    const planted = "[Environment]::SetEnvironmentVariable('Path', $value, 'User')";
    assert.equal(scanUserPathWriters([file], () => planted).length, 1, file);
  }
}
