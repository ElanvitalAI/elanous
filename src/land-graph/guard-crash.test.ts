import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyLandExit } from './land-graph.js';
import { landHeld, landMergeLocked } from './train/live.js';

test('stale guard crash is infrastructure, not a head refusal', () => {
  const text = "error: Cannot find module './missing'\nSTOP stale-base-revert rc=1";
  expect(classifyLandExit(11, text)).toBe('gh-error');
  expect(landHeld(text, 11)).toBe(true);
});

test('a real stale-base verdict remains a refusal', () => {
  const text = 'REFUSE stale-base-revert: landing would remove recent main content\nSTOP stale-base-revert rc=1';
  expect(classifyLandExit(11, text)).toBe('stale-base-revert');
  expect(landHeld(text, 11)).toBe(false);
});

test('new guard infrastructure marker remains transient', () => {
  const text = "error: Cannot find module './missing'\nHOLD stale-base-revert infra rc=1";
  expect(classifyLandExit(3, text)).toBe('gh-error');
  expect(landHeld(text, 3)).toBe(true);
});

test('markerless rc 124 and signal exits classify as guardInfra', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-crash-'));
  try {
    for (const rc of [124, 143]) {
      const r = await landMergeLocked({
        argv: ['bash', '-c', `exit ${rc}`],
        env: process.env,
        lockFile: join(dir, `merge-${rc}.lock`),
        timeoutMs: 10_000,
        retryMs: 1,
      });
      expect(r.landed).toBe(false);
      expect(r.held).toBe(true);
      expect(r.guardInfra).toBe(true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
