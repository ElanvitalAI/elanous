import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-54521-PROOF.js';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';

test('host override above default opens that many seats for landing checks', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-override-'));
  try {
    const now = Date.parse('2026-12-22T05:10:00Z');
    const host = 'sim-host';
    const fact: HostFact = { host, ncpu: 32, guardian: { capacity: { cores: 32, memGb: 256 } },
      memAvailGb: null, loadAt: new Date(now).toISOString(), roles: ['hand'], priority: 1,
      health: 'healthy', paid: false, paidApproved: true, hq: false, source: 'ledger', note: null };
    const settings = resolveGateRemoteSettings({ hostCap: 2, hostCaps: { [host]: 4 } }, {});
    const store = liveDeskStore(root);
    const laneHosts = [{ host, ncpu: 32, load1: 0.1, capacity: null, active: 0, ok: true, why: '' }];
    const room = () => liveRoom('cheap-check', now, root, store, {}, { laneHosts, facts: [fact], settings });
    expect(room()[0]?.slotCap).toBe(4);
    const aliasSettings = resolveGateRemoteSettings({ hostCap: 2, hostCaps: { [host]: 4 } }, {});
    const aliasHosts = [{ ...laneHosts[0]!, host: `worker@${host}` }];
    expect(liveRoom('cheap-check', now, root, store, {}, { laneHosts: aliasHosts, facts: [fact], settings: aliasSettings })[0]?.slotCap).toBe(4);
    expect(liveRoom('cheap-check', now, root, store, {}, { laneHosts, facts: [], settings })[0]?.slotCap).toBe(4);
    const kinds = loadJobKinds();
    for (let i = 1; i <= 3; i++) submit(store, kinds, { kind: 'cheap-check', by: 'land-train',
      params: { pr: String(i), head: 'a'.repeat(40), main: 'b'.repeat(40) } }, now);
    const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'sim-hq', alive: () => true, kill: () => {},
      room: lane => lane === 'cheap-check' ? room() : [], registryHosts: () => new Set([host]), launch: () => process.pid });
    expect(report.launched.filter(job => job.host === host).length).toBe(3);
    expect(report.waiting ?? []).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supervisors/GOAL-LAND-REPAIR-54521-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-54521-PROOF.yaml'), 'utf8')).toContain('id: GOAL-LAND-REPAIR-54521-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-54521-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-LAND-REPAIR-54521-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-LAND-REPAIR-54521-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-desk-host-slots-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-54521-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
