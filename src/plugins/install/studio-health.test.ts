import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { studioFailed, studioQuarantinedVersion, studioSucceeded } from './studio-health.js';
const dirs: string[] = [];
function root() { const dir = mkdtempSync(join(tmpdir(), 'studio-health-')); dirs.push(dir); return dir; }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('only two failures of the same version restore the recorded success', () => {
  const dir = root();
  studioSucceeded(dir, 'local', 'alpha', '1.0.0');
  expect(studioFailed(dir, 'local', 'alpha', '2.0.0')).toBeUndefined();
  expect(studioFailed(dir, 'local', 'alpha', '3.0.0')).toBeUndefined();
  expect(studioFailed(dir, 'local', 'alpha', '3.0.0')).toBe('1.0.0');
  expect(studioQuarantinedVersion(dir, 'local', 'alpha')).toBe('3.0.0');
  expect(studioQuarantinedVersion(dir, 'local', 'beta')).toBeUndefined();
  studioSucceeded(dir, 'local', 'alpha', '3.0.0');
  expect(studioQuarantinedVersion(dir, 'local', 'alpha')).toBe('3.0.0');
  studioSucceeded(dir, 'local', 'alpha', '4.0.0');
  expect(studioQuarantinedVersion(dir, 'local', 'alpha')).toBeUndefined();
});

test('failure without a proven version and broken state never fabricate a restoration', () => {
  const dir = root();
  expect(studioFailed(dir, 'local', 'alpha', '2.0.0')).toBeUndefined();
  expect(studioFailed(dir, 'local', 'alpha', '2.0.0')).toBeUndefined();
  mkdirSync(join(dir, 'plugins'), { recursive: true });
  writeFileSync(join(dir, 'plugins', 'studio-health.json'), '{broken');
  expect(() => studioFailed(dir, 'local', 'alpha', '2.0.0')).toThrow();
});
