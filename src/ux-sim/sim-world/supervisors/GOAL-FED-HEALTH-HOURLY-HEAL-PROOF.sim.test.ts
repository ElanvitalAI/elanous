// Preserve both the hourly sweep proof and the shared ledger retry proof.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFedHealthSweepPolicy, loadLiaisonRouting, observeFederationHealth, recoverFederationHealth, verifyFederationHealthSweep } from '../../../kit/fed-health-sweep/index.js';
import { readFedHealthPolicy, readFedHealthRows } from '../../../kit/fed-health-ledger/index.js';
import { postFedHealth } from '../../../kit/fed-health-ledger/live.js';

test('hourly federation health sweep heals an expired clamp and does not heal it twice', () => {
  const root = mkdtempSync(join(process.env.SIM_UNIVERSE_ROOT || tmpdir(), 'hourly-health-'));
  try {
    const now = new Date('2026-12-19T01:00:00.000Z');
    const path = join(root, 'loop-agents', 'guardian', 'stage-clamp.json');
    mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
    writeFileSync(path, JSON.stringify({ clamps: [{ stage: 'pregate', expiresAt: '2026-12-18T23:00:00.000Z' }] }));
    const policy = loadFedHealthSweepPolicy();
    const liaison = loadLiaisonRouting();
    const observation = observeFederationHealth(root, now, policy, liaison, 'GUARDIAN');
    expect(observation.staleClampCount).toBe(1);
    const recovery = recoverFederationHealth(root, observation, 'execute-recover', now, policy, 'GUARDIAN');
    expect(recovery.unresolved).toEqual([]);
    expect(JSON.parse(readFileSync(path, 'utf8')).clamps).toEqual([]);
    expect(verifyFederationHealthSweep(root, now.getTime() - 1000).outcome).toBe('ok');
    const next = new Date('2026-12-19T02:00:00.000Z');
    const again = observeFederationHealth(root, next, policy, liaison, 'GUARDIAN');
    expect(again.staleClampCount).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The shared FED-HEALTH-HOURLY-HEAL ledger door; hourly scheduling is not asserted here.

test('federation health shared ledger retains one observation on retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'hourly-heal-ledger-'));
  try {
    const policy = readFedHealthPolicy();
    if (!policy) throw new Error('fed health policy unavailable');
    const input = { kind: 'observe' as const, from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@x', body: 'synthetic', id: 'fh:o:hourly-proof' };
    const now = new Date('2026-12-19T00:00:00Z');
    expect(postFedHealth(root, input, now, policy).fresh).toBe(true);
    expect(postFedHealth(root, input, now, policy).fresh).toBe(false);
    const rows = readFedHealthRows(root, policy!);
    expect(rows.map(r => [r.id, r.kind, r.class, r.severity])).toEqual([['fh:o:hourly-proof', 'observe', 'kpi-unacted', 'P0']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
