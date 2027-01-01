import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { BUILD_LOG_DEFAULT_MAX_BYTES, createBuildLogStore, loadBuildLogLimits } from './build-log.js';

test('runtime policy reader loads the shipped build-log limits', () => {
  expect(JSON.stringify(loadBuildLogLimits())).toBe('{"min":512,"default":65536,"max":1048576}');
});

test('build log policy reads shipped values, clamps overrides, and rejects invalid policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'build-log-policy-'));
  try {
    const policy = parse(readFileSync(new URL('../../graphs/policies/app-build-log.yaml', import.meta.url), 'utf8'));
    expect(BUILD_LOG_DEFAULT_MAX_BYTES).toBe(policy.default_bytes);
    const belowMinimum = policy.min_bytes - 1;
    const store = createBuildLogStore({ root: dir, appId: 'app', versionId: 'v1', policy: { maxBytes: belowMinimum } });
    store.write({ name: 'build', startedAt: 'now', outcome: 'failed', checkOutput: 'x'.repeat(2000) });
    expect(statSync(store.path).size).toBeLessThanOrEqual(policy.min_bytes);
    expect(() => createBuildLogStore({ root: dir, appId: 'app', versionId: 'v2', policy: { maxBytes: NaN } })).toThrow('invalid build log policy');
    const invalid = join(dir, 'invalid.yaml');
    writeFileSync(invalid, 'version: 1\nmin_bytes: 512\ndefault_bytes: 100\nmax_bytes: 1000\n');
    expect(() => loadBuildLogLimits(invalid)).toThrow('invalid build log policy');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
