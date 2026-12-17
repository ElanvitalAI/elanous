// Exercise the real RES patrol and Guardian ledger reader with fake cloud inventory.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadGuardianVmPolicy, readGuardianVms } from '../../../res-policy/guardian-vms.js';
import { runResPatrolWith, type PatrolRunDeps } from '../../../res-policy/patrol-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-RES-SPOT-KNOWN',
  title: 'RES recognizes and charges Guardian spot VMs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guardian-res-spot-known');
    const policy = loadGuardianVmPolicy();
    const meter = join(root, policy.meterPath);
    mkdirSync(dirname(meter), { recursive: true });
    const start = new Date(2026, 11, 10, 12, 0, 0);
    const now = new Date(2026, 11, 10, 13, 0, 0);
    // These workers have gate/test/hand roles, not burst. Their names follow the spot door's AWS convention.
    const spots = [
      { host: 'spot-aws-gate', id: 'i-gate', role: 'gate', price: 0.1 },
      { host: 'spot-aws-test', id: 'i-test', role: 'test', price: 0.2 },
      { host: 'spot-aws-hand', id: 'i-hand', role: 'hand', price: 0.3 },
    ];
    for (const s of spots) appendFileSync(meter, `${JSON.stringify({ ts: start.toISOString(), host: s.host, instanceId: s.id, provider: 'aws', market: 'spot', action: 'start', result: 'confirmed', hourlyUsd: s.price, source: 'guardian-spot' })}\n`);
    const inventory = spots.map((s) => ({ id: s.id, name: `elanous-${s.host}`, state: 'running', protected: null }));
    let spend = NaN;
    const deps: PatrolRunDeps = {
      now: () => now, config: () => ({ dormant: true, policy: { cloudHosts: [], preApprovedTestHosts: [], forbiddenTestHosts: [] } }),
      ledger: () => [], processTable: () => [], localHost: () => 'sim-local', inflightDir: () => join(root, 'no-inflight'), alive: () => false,
      cloud: async () => inventory, credentials: async () => [], statePath: () => join(root, 'state.json'),
      applyReap: async () => ({ ok: true, detail: 'sim' }), runVmCommand: () => ({ status: 0, output: '' }),
      recordDecision: () => undefined, postCard: () => undefined,
      guardianVms: () => readGuardianVms(root, policy), simulationObserver: (_at, snap) => { spend = snap.vmSpentTodayUsd; },
    };
    const result = await runResPatrolWith(deps, { dryRun: true });
    const observedSpend = spend;
    const unknown = result.findings.filter((f) => f.rule === 'unknown-vm').map((f) => f.subject);
    // Negative control: the same running inventory without the owner ledger must not become known.
    const control = await runResPatrolWith({ ...deps, guardianVms: () => [] }, { dryRun: true });
    const controlUnknown = control.findings.filter((f) => f.rule === 'unknown-vm').length;
    ctx.recorder.event('spot-patrol', { roles: spots.map((s) => s.role), unknown, spend: observedSpend, controlUnknown });
    if (unknown.length !== 0 || Math.abs(observedSpend - 0.6) > 1e-9 || controlUnknown !== 3) {
      return simWorldFailure('spot patrol mismatch', JSON.stringify({ unknown, spend: observedSpend, controlUnknown }));
    }
    return { ok: true };
  },
}];
