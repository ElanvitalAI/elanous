import { test, expect } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { adapterJournal } from './machine-adapter-retry.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { machineDoors } from './machine-live.js';
import { policy } from './machine-bundles.js';
import { runnerPolicy, type measureWindows } from './win-receipt-runner.js';

// A Windows check goes to the program only where a Windows machine is.
const windowsThere = { hosts: () => [{ host: 'win-sim', tags: [runnerPolicy().host_tag, 'role:' + runnerPolicy().host_role], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const }] };

test('failed Windows adapter falls back without losing successful adapter results', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-adapter-fallback-'));
  try {
    const adapter = join(root, policy.adapter);
    writeFileSync(adapter, `#!/bin/sh\nread input\ncase "$input" in *windows/1/head*) exit 1;; *) echo '{"windows/2/head":"core"}';; esac\n`);
    chmodSync(adapter, 0o755);
    const items = [1, 2].map(number => ({ key: `windows/${number}/head`, topic: 'windows', number, head: 'a'.repeat(40), files: [], title: '' }));
    const inspected: number[] = [];
    const input = { root, repo: process.cwd(), ...windowsThere, store: { inspect: (pr: { number: number }) => { inspected.push(pr.number); return 'receipt-pass'; } } } as unknown as Parameters<typeof measureWindows>[0];
    expect(await machineDoors(input).measure('windows', items)).toEqual({ 'windows/1/head': 'pass', 'windows/2/head': 'core' });
    expect(inspected).toEqual([1]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Windows adapter empty results respect cooldown and cap across calls', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-bundle-adapter-'));
  try {
    const count = join(root, 'count');
    const adapter = join(root, policy.adapter);
    writeFileSync(adapter, `#!/bin/sh\necho attempt >> '${count}'\necho '{}'\n`);
    chmodSync(adapter, 0o755);
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const input = { root, repo: process.cwd(), now: () => clock, ...windowsThere } as unknown as Parameters<typeof measureWindows>[0];
    const items = [1, 2, 3].map(number => ({ key: `windows/${number}/head`, topic: 'windows', number, head: 'a'.repeat(40), files: [], title: '' }));
    const measure = machineDoors(input).measure;
    expect(await measure('windows', items)).toEqual({});
    expect(await measure('windows', items)).toEqual({});
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(3);
    for (let n = 0; n < 4; n++) { clock += 300_000; await measure('windows', items); }
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(9);
    const rows = readFileSync(adapterJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(items.map(item => rows.filter(r => r.key === item.key && r.reason === 'no-result').map(r => r.attempt))).toEqual([[1, 2, 3], [1, 2, 3], [1, 2, 3]]);
    expect(items.map(item => rows.find(r => r.key === item.key && r.attempt === 3 && r.reason === 'no-result')?.handoff)).toEqual(['Machine unavailable · OP waiver required', 'Machine unavailable · OP waiver required', 'Machine unavailable · OP waiver required']);
    expect(rows.some(r => r.reason === 'cooldown')).toBe(true);
    expect(rows.some(r => r.reason === 'attempt-cap')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Mac adapter empty results respect cooldown and cap across calls', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-adapter-'));
  try {
    const count = join(root, 'count');
    const adapter = join(root, policy.adapter);
    writeFileSync(adapter, `#!/bin/sh\necho attempt >> '${count}'\necho '{}'\n`);
    chmodSync(adapter, 0o755);
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const input = { root, repo: process.cwd(), now: () => clock } as Parameters<typeof measureWindows>[0];
    const items = [1, 2, 3].map(number => ({ key: `mac/${number}/head`, topic: 'mac', number, head: 'a'.repeat(40), files: [], title: '' }));
    const measure = machineDoors(input).measure;
    await measure('mac', items);
    await measure('mac', items);
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(3);
    for (let n = 0; n < 4; n++) { clock += 300_000; await measure('mac', items); }
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(9);
    const rows = readFileSync(adapterJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(items.map(item => rows.filter(r => r.key === item.key && r.reason === 'no-result').map(r => r.attempt))).toEqual([[1, 2, 3], [1, 2, 3], [1, 2, 3]]);
    expect(rows.filter(r => r.reason === 'attempt-cap')).toHaveLength(6);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
