import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, tick, type IncidentNotice } from './index.js';

test('repeated contradiction refreshes the next notice and suppresses CROWN for non-decisions', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-reading-'));
  try {
    const policy = { ...loadIncidentPolicy().policy!, elnOp: 'TEST-OWNER' };
    const sent: IncidentNotice[] = [];
    const io = { stateRoot: root, policy, crownDecides: () => false, notify: (n: IncidentNotice) => { sent.push(n); } };
    const key = 'elan-contradiction:sample:acted-0';
    expect(raise(io, { key, by: 'SAMPLE', owner: policy.elnOp, detail: 'capsules 0 at 2026-12-20T22:51:00Z' }, new Date('2026-12-20T22:51:00Z')).outcome).toBe('opened');
    expect(sent[0]!.body).not.toContain('CROWN');
    expect(raise(io, { key, by: 'SAMPLE', owner: policy.elnOp, detail: 'capsules 1 at 2026-12-22T23:22:00Z' }, new Date('2026-12-22T23:22:00Z')).outcome).toBe('merged');
    tick(io, new Date('2026-12-22T23:22:00Z'));
    expect(sent.at(-1)!.body).toContain('capsules 1 at 2026-12-22T23:22:00Z');
    expect(readIncidents(io)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('repeated identical readings keep one incident and its measured detail', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-reading-repeat-'));
  try {
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: root, policy };
    const input = { key: 'elan-contradiction:sample:acted-0', by: 'SAMPLE', owner: policy.elnOp, detail: 'capsules 1 measured 2026-12-22T23:22:00.000Z' };
    const at = new Date('2026-12-22T23:22:00.000Z');
    expect(raise(io, input, at).outcome).toBe('opened');
    expect(raise(io, input, at).outcome).toBe('merged');
    expect(raise(io, input, at).outcome).toBe('merged');
    const incidents = readIncidents(io);
    expect(incidents).toHaveLength(1);
    expect(incidents[0]!.meta.detail).toBe('capsules 1 measured 2026-12-22T23:22:00.000Z');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
