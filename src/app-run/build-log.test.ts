import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuildLogStore } from './build-log.js';
import { handleBuildLogRead } from '../app-card/acts/build-log.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-63121-PROOF.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('supervisor proof runs the existing build history and version log product routes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'build-log-proof-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a secret line is masked in an uncut log on disk', () => {
  const root = mkdtempSync(join(tmpdir(), 'build-log-secret-'));
  try {
    const store = createBuildLogStore({ root, appId: 'notes', versionId: 'v2' });
    store.write({ name: 'build', startedAt: 'now', outcome: 'failed', failingLine: 'API_KEY=sk_test_abcdefghijklmnopqrstuvwx' });
    const disk = readFileSync(store.path, 'utf8');
    expect(disk).not.toContain('sk_test_abcdefghijklmnopqrstuvwx');
    expect(disk).toContain('[redacted · 40 characters]');
    expect(store.read()?.outcome).toBe('failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('bounded build logs remain readable and mask secrets before writing', () => {
  const root = mkdtempSync(join(tmpdir(), 'build-log-kept-'));
  try {
    const store = createBuildLogStore({ root, appId: 'notes', versionId: 'v1', policy: { maxBytes: Number('512') } });
    store.write({ name: 'build', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:01Z', outcome: 'failed', failingLine: 'FAIL test', checkOutput: 'x'.repeat(3000) + '\nAPI_KEY=sk_test_abcdefghijklmnopqrstuvwx' });
    expect(statSync(store.path).size).toBeLessThanOrEqual(Number('512'));
    expect(readFileSync(store.path, 'utf8')).not.toContain('sk_test_abcdefghijklmnopqrstuvwx');
    const result = handleBuildLogRead({ root, appId: 'notes', versionId: 'v1' });
    expect(result.status).toBe(200);
    if (result.status !== 200) throw new Error('missing build log');
    expect(result.body.log).toMatchObject({ appId: 'notes', versionId: 'v1', outcome: 'failed', cut: true });
    expect(result.body.log.steps[0]).toMatchObject({ name: 'build', outcome: 'failed', failingLine: 'FAIL test' });
    store.write({ name: 'retry', startedAt: 'later', outcome: 'passed' });
    expect(store.read()?.cut).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
