import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

test('repair asks the brain before sending in the real placement scene', () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-brain-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  try {
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-24T11:00:00Z');
    const id = 'FU-MAIN-14F0998DF8D46B1D6637';
    const goal = { id, title: id, version: 'sim', kind: 'main-red', repairKey: 'sim', external: true, world: 'fleet', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified',
      attempts: 0, // 출처: #60239 — newly queued goal fixture
      at: now.toISOString(), triedHosts: [],
      goal: 'Repair the failing test on main.', files: ['src/example.test.ts'], evidenceRecovered: true };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission', 'main-red': 'mission', repair: 'mission' }, spot: {} }, limited: {} }));
    const calls: string[] = [];
    let available = false;
    const ports = {
      hosts: () => ['host-a'], openRepairs: () => [], missionAvailable: () => ({ door: 'native', why: 'sim' }),
      missionBrain: () => { calls.push('ask'); return available ? { door: 'native', agent: 'codex', route: 'codex', payer: 'codex', model: null, account: null, pace: null, why: 'sim' } : { wait: 'brain unavailable' }; },
      launchMission: () => { calls.push('send'); return { ok: true, id: 'sim-mission' }; },
      mail: () => true,
    } as unknown as ConductorPorts;
    const p = loadFleetConductorPolicy();
    const d = { now, dir, runId: 'sim', ports, policy: { ...p, yield: { ...p.yield, explorationShare: 0, forcedCapsule: false } } };
    nodePlace(d);
    expect(calls).toEqual(['ask']);
    expect(readLedger(d).goals[id]!.brainWait?.why).toContain('brain unavailable');
    available = true;
    calls.length = 0;
    nodePlace(d);
    expect(calls).toEqual(['ask', 'send']);
    expect(readLedger(d).goals[id]!.status).toBe('placed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
