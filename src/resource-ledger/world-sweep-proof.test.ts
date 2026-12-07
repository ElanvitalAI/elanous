import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markSwept } from './world-cli.js';
import { REGISTRIES_SCOPE } from './world-registry.js';
import type { WorldSweepProof } from './world-sweep-proof.js';

test('registry success cannot publish a fresh result when the expected host probe failed', () => {
  const root = mkdtempSync(join(tmpdir(), 'world-sweep-proof-'));
  try {
    const host = 'fixture-' + 1;
    const now = new Date('2026-01-01T00:07:00Z');
    const row = { seen: 0, appeared: 0, gone: 0, declared: 0 };
    const scopes = [
      { ...row, scope: REGISTRIES_SCOPE, ok: true, error: null },
      { ...row, scope: host, ok: false, error: 'synthetic probe failure' },
    ];
    const report: WorldSweepProof = { at: now.toISOString(), lines: scopes.length, seeded: 0, scopes };
    expect(() => markSwept(report, now, { root, requiredHost: host }))
      .toThrow('synthetic probe failure');
    expect(existsSync(join(root, 'loop-agents', 'guardian', 'world-sweep.json'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a blocked artifact path fails the sweep before it emits a watcher beat', () => {
  const root = mkdtempSync(join(tmpdir(), 'world-sweep-proof-'));
  try {
    const host = 'fixture-' + 1;
    const now = new Date('2026-01-01T00:07:00Z');
    const path = join(root, 'loop-agents', 'guardian', 'world-sweep.json');
    mkdirSync(path, { recursive: true });
    const scopes = [{ scope: host, ok: true, error: null, seen: 0, appeared: 0, gone: 0, declared: 0 }];
    const report: WorldSweepProof = { at: now.toISOString(), lines: scopes.length, seeded: 0, scopes };
    expect(() => markSwept(report, now, { root, requiredHost: host })).toThrow('world-sweep.json');
    expect(existsSync(join(root, 'watchers', 'beats.jsonl'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
