import { expect, test } from 'bun:test';
import { writeFileSync, rmSync } from 'node:fs';
import { conductorTestDir } from './conductor-test-dir.js';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, takeShipTicketsFromLedger, writeShipResultToLedger, type ConductorPorts } from './graph-nodes.js';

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
    job = takeShipTicketsFromLedger(d, l)[0]!;
    writeShipResultToLedger(d, l, job, { ok: false, unreached: true, detail: 'offline' }, []);
    job = takeShipTicketsFromLedger(d, l)[0]!;
    writeShipResultToLedger(d, l, job, { ok: true, pr: 0, head }, []);
    expect(l.goals.m).toMatchObject({ status: 'done', commit: { head, ref: 'refs/heads/work/m' } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
