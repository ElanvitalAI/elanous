import { expect, test } from 'bun:test';
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/goal-case-repair-2c057f2e-13068-1-proof.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { join } from 'node:path';
import { failures } from '../failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, takeShipTicketsFromLedger, tellUnnamed, writeShipResultToLedger, type ConductorPorts } from './graph-nodes.js';
import { settleOutcomes } from './harvest-outcomes.js';

test('shipment proof scene returns a promise and checks both outcomes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'shipment-proof-'));
  const events: unknown[] = [];
  try {
    const context = { universeRoot, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    const result = simWorldScenarios[0]!.run(context);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toEqual({ ok: true });
    expect(events).toEqual([
      { terminal: false, outcome: 'commit', cases: 0 },
      { terminal: true, outcome: 'agent-fail', cases: 1 },
    ]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test.each(['refused', 'done'])('commit-only %s relay branch is pinned and retried', state => {
  const dir = conductorTestDir('commit-only-');
  const head = 'a'.repeat(40), start = '2026-12-22T03:00:00.000Z';
  try {
    const policy = loadFleetConductorPolicy();
    const summary = state === 'refused'
      ? `HQ shipment refused for mission m after 2 attempt(s); branch work/m kept on spot-1 in /tmp/repo: head=${head} scope`
      : `COMMIT_ONLY_BRANCH head=${head} branch=work/m repo=/tmp/repo`;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {},
      goals: { m: { id: 'm', title: 'm', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at: start, triedHosts: [], batch: 'b', terms: { commitOnly: true } } },
      batches: { b: { id: 'b', host: 'spot-1', goals: ['m'], at: start, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local' } } }));
    const ports = { hosts: () => ['spot-1'], mail: () => true, readMission: () => ({ status: state === 'done' ? 'done' : 'failed', summary }) } as unknown as ConductorPorts;
    const d = { dir, now: new Date(Date.parse(start) + 60_000), runId: 'r', policy, ports };
    nodeHarvest(d);
    const l = readLedger({ dir });
    expect(l.goals.m?.ship).toMatchObject({ host: 'spot-1', branch: 'work/m', repo: '/tmp/repo', expectedHead: head });
    let job = takeShipTicketsFromLedger(d, l)[0]!;
    expect(job).toMatchObject({ branchOnly: true, expectedHead: head });
    writeShipResultToLedger(d, l, job, { ok: false, unreached: true, detail: 'offline' }, []);
    expect(l.goals.m?.status).toBe('ship');
    settleOutcomes(l.batches, l.goals);
    expect(l.batches.b!.outcomes![0]!.class).toBe('handed-over');
    job = takeShipTicketsFromLedger(d, l)[0]!;
    writeShipResultToLedger(d, l, job, { ok: false, unreached: true, detail: 'offline' }, []);
    job = takeShipTicketsFromLedger(d, l)[0]!;
    const published = state === 'done' ? 'work/m-retry-aaaaaaaaaaaa-1' : undefined;
    writeShipResultToLedger(d, l, job, { ok: true, pr: 0, head, ...(published ? { branch: published } : {}) }, []);
    expect(l.goals.m).toMatchObject({ status: 'done', commit: { head, ref: published ? 'refs/heads/work/m-retry-aaaaaaaaaaaa-1' : 'refs/heads/work/m' } });
    if (!published) {
    writeShipResultToLedger(d, l, job, { ok: true, pr: 0, head }, []);
    expect(l.goals.m).toMatchObject({ status: 'done', commit: { head, ref: 'refs/heads/work/m' } });
    }
    settleOutcomes(l.batches, l.goals);
    tellUnnamed(d, l);
    expect(l.batches.b!.outcomes![0]!.class).toBe('commit');
    expect(l.batches.b!.outcomes![0]!.inboxCase).toBeUndefined();
    expect(failures(join(dir, '..', '..'))).toHaveLength(0);
    expect(l.goals.m?.pr).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('commit-only terminal shipment failure remains a fleet failure', () => {
  const dir = conductorTestDir('commit-only-failed-');
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', start = '2026-12-22T03:00:00.000Z';
  try {
    const policy = loadFleetConductorPolicy();
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {},
      goals: { m: { id: 'm', title: 'm', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at: start, triedHosts: [], batch: 'b', terms: { commitOnly: true } } },
      batches: { b: { id: 'b', host: 'spot-1', goals: ['m'], at: start, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local' } } }));
    const ports = { hosts: () => ['spot-1'], mail: () => true, readMission: () => ({ status: 'done', summary: `COMMIT_ONLY_BRANCH head=${head} branch=work/m repo=/tmp/repo` }) } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-22T03:01:00.000Z'), runId: 'r', policy, ports };
    nodeHarvest(d);
    const l = readLedger({ dir });
    const job = takeShipTicketsFromLedger(d, l)[0]!;
    writeShipResultToLedger(d, l, job, { ok: false, detail: 'synthetic transfer rejected' }, []);
    settleOutcomes(l.batches, l.goals);
    tellUnnamed(d, l);
    tellUnnamed(d, l);
    expect(l.batches.b!.outcomes![0]!.class).toBe('agent-fail');
    expect(l.batches.b!.outcomes![0]!.inboxCase).toBeTruthy();
    expect(failures(join(dir, '..', '..'))).toHaveLength(1);
    expect(l.goals.m?.commit).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
