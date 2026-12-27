// FU-RECOVERY-FF80E299E95FEDB61554-10 — "Fleet canary below target": canary_pass_ratio 0 · bulk_hold_hours 21.05 · stall 10.2 min.
// Combines both proofs:
// 1) A 21.05h canary hold whose only result is a lease timeout is bounded, opened via one audited decision, and escalated.
// 2) Pending probes do not contribute to canary_pass_ratio, while completed probes and retry file pins still work.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { observeAxes } from '../../../kit/director-catch/axes.js';
import { supervise } from '../../../kit/fleet-conductor/fleet-lead.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeRead, nodeReport, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { bulkHeld, canaryLedger, launchIfOpen } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

async function runHoldExpiry(ctx: SimWorldScenarioContext, root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const policy = loadFleetConductorPolicy();
  const start = Date.now(), at = (min: number) => new Date(start + min * 60_000);
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'sim' };
  const sha = 'd'.repeat(40), calls: string[] = [];
  // The reported install: verified 21.05h (1263 min) before the observation.
  const req = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' } }, at(-1263));
  assert(req.ok, JSON.stringify(req));
  assert(closeRequest(io, { ...req, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target: sha }, at(-1263)));
  const db = canaryLedger(root);
  try {
    const ports: ConductorPorts = {
      boards: () => ['0.4.23'], boardList: () => [], throughput: () => ({ lands: null, target: null }),
      boardSet: () => false, brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => { throw Error('unexpected dispatch'); }, readBatch: () => null,
      pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
      prView: () => null, prReady: () => false, mail: (key, _, to) => { calls.push(to + '/' + key.split(':')[0]); return true; },
      fleetLead: {
        sinceInstall: () => [], railNow: () => false,
        // The probe starts 1262 min ago and never harvests — the lease (45 min) is long expired.
        canary: async request => {
          assert.equal(db.query('UPDATE installs SET started=? WHERE request=? AND installSha=?').run(at(-1262).getTime(), request, sha).changes, 1);
          calls.push('canary');
        },
      },
    };
    const tick = async (min: number) => {
      const d = { dir, now: at(min), policy, ports, runId: 'tick-' + min };
      await nodeRead(d); nodeReport(d);
      const row = db.query('SELECT row FROM chain WHERE run=?').get(d.runId) as { row: string } | null;
      if (!row) throw Error('missing fleet supervisor chain');
      ctx.recorder.event('observe', JSON.parse(row.row));
      return JSON.parse(row.row);
    };
    await tick(0);
    const held = await tick(1);
    // The reported shape: nothing passed, the hold is 21h old, the failed probe is a lease timeout (not a regression).
    if (held.health.canary_pass_ratio !== 0 || held.health.bulk_hold_hours !== 0)
      return simWorldFailure('Reported failure shape not reproduced', JSON.stringify(held.health));
    assert.equal(held.failed.reason, 'lease expired');
    assert.deepEqual(calls.filter(c => c !== 'TC/fleet-autopsy' && c !== 'OP/fleet-stall'), ['canary']);
    // Autopsy to the owner and the stall to OP fire once the chain is 1264 min old (limit 60).
    assert(calls.includes('TC/fleet-autopsy'));
    assert(calls.includes('OP/fleet-stall'));
    assert(held.age > 1263 && held.age < 1265, 'stall age ' + held.age);
    // A lease timeout is no regression: the ledger hold past hold_min (15) expires into one audited decision and opens.
    if (bulkHeld(root, true)) return simWorldFailure('Bulk stayed held 21h without a regression result', JSON.stringify(held));
    assert.equal((db.query('SELECT COUNT(*) AS n FROM decisions WHERE installSha=?').get(sha) as { n: number }).n, 1);
    assert.equal(launchIfOpen(root, () => calls.push('wave')), true);
    const opened = await tick(2);
    assert.equal(opened.fact, 'fleet-canary-open');
    assert.equal(opened.health.bulk_hold_hours, 0);
    assert(opened.actions.includes('fleet-bulk-open'));
    assert(!opened.actions.includes('fleet-bulk-hold'));
    assert.equal(calls.filter(c => c === 'canary').length, 1);
    return { ok: true as const };
  } finally { db.close(); }
}

async function runCompletedProbesOnly(ctx: SimWorldScenarioContext, root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date(), sha = 'a'.repeat(40);
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'sim' };
  const req = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' } }, now);
  assert(req.ok);
  assert(closeRequest(io, { ...req, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target: sha }, now));
  const policy = loadFleetConductorPolicy();
  const ports = { mail: () => true } as Partial<ConductorPorts> as ConductorPorts;
  const tick = async (runId: string) => {
    const d = { dir, policy, ports, now, runId };
    await supervise(d, readLedger(d), new Map(), {
      sinceInstall: () => [], railNow: () => false, canary: async () => {},
    });
    const hits: string[] = [];
    const { numbers } = observeAxes(root, now.getTime(), null, null, () => 1,
      (line, ref) => hits.push(ref + '/' + line), []);
    const reading = [numbers.canary_pass_ratio, hits, bulkHeld(root, true)];
    ctx.recorder.event(runId, { reading });
    return reading;
  };
  assert.deepEqual(await tick('pending'), [null, [], true]);
  const db = canaryLedger(root);
  try {
    const record = (goal: string, stage: string, reason: string) =>
      db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, goal, JSON.stringify({ goal, stage, reason, sha, pr: 42 }));
    record('implement-aaaaaaaaaaaa-1', 'S10', 'ok');
    assert.deepEqual(await tick('gate-passed'), [1, [], false]);
    record('repair-aaaaaaaaaaaa-2', 'S1', 'failed');
    record('repair-aaaaaaaaaaaa-3', 'S1', 'failed');
    assert.deepEqual(await tick('observations'), [1 / 3, [], false]);
  } finally { db.close(); }

  // Retry a previously failed capsule with its file pin, then harvest the open PR.
  const id = 'FU-RECOVERY-FF80E299E95FEDB61554-10';
  const goal = { id, version: '0.4.23', kind: 'implement', world: 'ops', priority: 'P0', title: id,
    done: 'Repair canary health', route: 'goal', why: 'retry', status: 'verified', attempts: 1,
    at: now.toISOString(), goal: 'Task: Repair canary health after a failed probe', brain: 'llm', triedHosts: ['first'], files: ['src/kit/fleet-conductor/fleet-lead.ts'] };
  const retryDir = join(root, 'retry', 'loop-agents', 'fleet-conductor');
  mkdirSync(retryDir, { recursive: true });
  writeFileSync(join(retryDir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {} }));
  writeFileSync(join(retryDir, 'execution.json'), JSON.stringify({ run: 'retry', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
  const retry: Partial<ConductorPorts> = {
    hosts: () => ['second'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    batchHost: () => ({ hostname: 'second', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 0 }),
    findEvidence: () => ({ files: ['src/kit/fleet-conductor/fleet-lead.ts'], notes: ['A completed canary probe failed.'] }),
    missionAvailable: () => missionDoorFor({ nativeLogin: false, relayCli: false, relayEnabled: false, relayUrl: null }),
    launch: (_, __, goals) => {
      assert.deepEqual(goals.map(g => g.files), [['src/kit/fleet-conductor/fleet-lead.ts']]);
      return { ok: true, detail: 'started' };
    },
    prView: () => ({ state: 'OPEN', head: sha, isDraft: true }),
    readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
      { id, state: 'done', summary: 'CHILD_RESULT ' + id + ' pr=42 head=' + sha },
    ] }),
  };
  const deps = { dir: retryDir, now, policy, ports: retry as ConductorPorts, runId: 'retry' };
  assert.equal(nodePlace(deps).outcome, 'placed');
  assert.deepEqual(nodeHarvest(deps).queued, [42]);
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-FF80E299E95FEDB61554-10',
    title: 'A 21h canary hold with zero passes is bounded, opened and escalated, and pending probes are excluded from ratio',
    async run(ctx) {
      const holdRoot = join(ctx.universeRoot, 'hold-expiry');
      const probeRoot = join(ctx.universeRoot, 'completed-probes');
      mkdirSync(holdRoot, { recursive: true });
      mkdirSync(probeRoot, { recursive: true });
      const hold = await runHoldExpiry(ctx, holdRoot);
      if (!hold.ok) return hold;
      return runCompletedProbesOnly(ctx, probeRoot);
    },
  },
];
