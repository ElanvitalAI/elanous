import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { policy } from './machine-bundles.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { landHome } from './land-graph.js';
import { adapterJournal } from './machine-adapter-retry.js';
import { machineDoors } from './machine-live.js';
import type { measureWindows } from './win-receipt-runner.js';

const item = { key: 'mac/42/head', topic: 'mac', number: 42, head: 'b'.repeat(40), files: [], title: '' };
test('missing Mac tool is recorded and capped, not reported as success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mac-no-tool-'));
  try {
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const input = { root, repo: process.cwd(), now: () => clock } as Parameters<typeof measureWindows>[0];
    const measure = machineDoors(input).measure;
    for (let i = 0; i < 5; i++) { expect(await measure('mac', [item])).toEqual({}); clock += 300_000; }
    const rows = readFileSync(adapterJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.filter(r => r.reason === 'adapter-missing').map(r => r.attempt)).toEqual([1, 2, 3]);
    expect(rows.find(r => r.reason === 'adapter-missing' && r.attempt === 3).handoff).toBe('Machine unavailable · OP waiver required');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('unreadable adapter journal fails closed rather than starting fresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mac-unread-journal-'));
  try {
    mkdirSync(adapterJournal(root), { recursive: true });
    const input = { root, repo: process.cwd() } as Parameters<typeof measureWindows>[0];
    await expect(machineDoors(input).measure('mac', [item])).rejects.toThrow('Cannot read machine adapter journal');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('one failed adapter item does not prevent another from succeeding', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mac-continue-'));
  try {
    const adapter = join(root, policy.adapter);
    writeFileSync(adapter, `#!/bin/sh\nread input\ncase "$input" in *mac/42/head*) exit 1;; *) echo '{"mac/43/head":"pass"}';; esac\n`);
    chmodSync(adapter, 0o755);
    const input = { root, repo: process.cwd() } as Parameters<typeof measureWindows>[0];
    const next = { ...item, number: 43, key: 'mac/43/head' };
    expect(await machineDoors(input).measure('mac', [item, next])).toEqual({ 'mac/43/head': 'pass' });
    const rows = readFileSync(adapterJournal(root), 'utf8');
    expect(rows).toContain('adapter-error');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('broken adapter journal fails closed instead of starting fresh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mac-broken-journal-'));
  try {
    mkdirSync(landHome(root), { recursive: true });
    writeFileSync(adapterJournal(root), '{broken\n');
    const input = { root, repo: process.cwd() } as Parameters<typeof measureWindows>[0];
    await expect(machineDoors(input).measure('mac', [item])).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
