import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { telemetry } from './hands-off-landing-lanes-in-the-system.js';

test('telemetry refuses an empty stage request even when the signal file is unreadable', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-telemetry-empty-'));
  try {
    const result = telemetry(root, 0, []);
    expect(result.ok).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('telemetry refuses missing and invalid wait observations instead of reporting zero', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-telemetry-'));
  try {
    const path = stageSignalsPath(root);
    mkdirSync(dirname(path), { recursive: true });
    for (const waitMinutes of [undefined, 'unknown', [null], [-1]]) {
      writeFileSync(path, JSON.stringify({ stage: 'land', waiting: 1, waitMinutes }) + '\n');
      expect(telemetry(root, 0, ['land']).ok).toBe(false);
    }
    writeFileSync(path, JSON.stringify({ stage: 'land', waiting: 0, waitMinutes: [] }) + '\n');
    expect(telemetry(root, 0, ['land']).ok).toBe(true);
    writeFileSync(path, JSON.stringify({ stage: 'land', waiting: 1, waitMinutes: [7] }) + '\n');
    const result = telemetry(root, 0, ['land']);
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.detail).observations[0].longestWait).toBe(7);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('telemetry refuses a null JSON line instead of crashing or reporting success', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-telemetry-null-'));
  try {
    const path = stageSignalsPath(root);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'null\n');
    const result = telemetry(root, 0, ['land']);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('land');
    const valid = JSON.stringify({ stage: 'land', waiting: 0, waitMinutes: [] });
    for (const invalid of ['null', '42', '[]', '{']) {
      writeFileSync(path, `${valid}\n${invalid}\n`);
      expect(telemetry(root, 0, ['land']).ok).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('telemetry refuses non-count queue observations instead of treating them as valid numbers', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-telemetry-queue-'));
  try {
    const path = stageSignalsPath(root);
    mkdirSync(dirname(path), { recursive: true });
    for (const waiting of [null, -1, 1.5, 'unknown']) {
      writeFileSync(path, JSON.stringify({ stage: 'land', waiting, waitMinutes: [] }) + '\\n');
      expect(telemetry(root, 0, ['land']).ok).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
