import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GREEN_EVIDENCE_PERMISSION } from '../../../kit/failure-inbox/green-permission.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const at = '2026-12-21T10:00:00.000Z';
const now = new Date('2026-12-21T10:12:00.000Z');
function world(ctx: SimWorldScenarioContext, ids: string[]) {
  const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const goals = Object.fromEntries(ids.map(id => [id, { id, version: '0.4.24', priority: 'P0', title: id, kind: 'implement', world: 'fleet',
    done: GREEN_EVIDENCE_PERMISSION, route: 'goal', why: 'synthetic', at,
    status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] } satisfies GoalRow]));
  const ledger: Ledger = { goals, pregates: {}, batches: { batch: { id: 'batch', host: 'synthetic-worker', goals: ids, at, state: 'placed', account: null,
    executionPath: 'capsule', hostClass: 'local', goalKinds: Object.fromEntries(ids.map(id => [id, 'implement'])) } } };
  const ports = { hosts: () => ['synthetic-worker'], readBatch: () => null, prView: () => null, crossStatus: () => new Map(),
    mainSubjectsRead: () => [], boardList: () => [], launch: () => { throw Error('Unexpected placement'); } } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now, ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
  const save = () => writeFileSync(ledgerPath(d), JSON.stringify(ledger));
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  return { d, ledger, save, events };
}
function judge(ctx: SimWorldScenarioContext, checks: Record<string, boolean>) {
  ctx.recorder.event('harvest-outcome.judgment', { synthetic: true, checks });
  const failures = Object.keys(checks).filter(k => !checks[k]);
  return failures.length ? { ok: false as const, diff: failures.join(', ') } : { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CAPSULE-HARVEST-OUTCOME-ROW-PROOF', title: 'Harvest preserves evidence closes, deleted goals, failure causes and telemetry',
  async run(ctx) {
    const w = world(ctx, ['PR', 'EVIDENCE', 'GONE', 'TIMEOUT', 'EMPTY', 'DENIED', 'MISSING', 'ELSEWHERE']);
    delete w.ledger.goals.GONE;
    w.ledger.goals.DENIED!.done = 'Open a PR';
    const green = (id: string) => `CHILD_RESULT ${id} pr=none test-green ${'a'.repeat(40)} 7 pass 0 fail`;
    const envelopes = [
      { id: 'PR', state: 'done', summary: 'CHILD_RESULT PR pr=321 head=abcdef1' },
      { id: 'EVIDENCE', state: 'done', testedGreen: true, summary: green('EVIDENCE'), measurement: { driver: 'subagent', minutes: 3, rss_mb: 128 } },
      { id: 'GONE', state: 'failed', summary: 'no brain supplied for code', rssPeakMb: 64 },
      { id: 'TIMEOUT', state: 'timeout', summary: 'stopped: goal timeout: over 90 min' },
      { id: 'EMPTY', state: 'done', summary: '' },
      { id: 'DENIED', state: 'done', testedGreen: true, summary: green('DENIED') },
      { id: 'ELSEWHERE', state: 'done', summary: 'Already completed by another writer' },
    ];
    w.d.ports.crossStatus = () => new Map([['ELSEWHERE', 'done']]);
    w.d.ports.readBatch = () => JSON.stringify({ envelopes });
    w.save();
    nodeHarvest(w.d);
    const batch = readLedger(w.d).batches.batch!;
    const rows = batch.outcomes ?? [];
    const event = w.events().find(e => e.kind === 'batch-harvested');
    const rates = executionYield([batch], at).local.implement?.capsule;
    nodeHarvest(w.d);
    const mission = world({ ...ctx, universeRoot: join(ctx.universeRoot, 'mission') }, ['EVIDENCE']);
    mission.ledger.batches.batch!.executionPath = 'mission';
    mission.d.ports.readMission = () => ({ status: 'done', testedGreen: true, summary: green('EVIDENCE') });
    mission.save();
    nodeHarvest(mission.d);
    const missionBatch = readLedger(mission.d).batches.batch!;
    // `inboxCase`, the number of the failure record, is put on the ledger's row after the event is written.
    const differs = rows.flatMap((r, i) => { const e = event?.outcomes?.[i] ?? {}; return [...new Set([...Object.keys(r), ...Object.keys(e)])].filter(k => k !== 'inboxCase' && JSON.stringify((r as never)[k]) !== JSON.stringify(e[k])).map(k => `${r.goal}.${k}`); });
    if (differs.length) return { ok: false, diff: `the event and the ledger differ: ${differs.join(', ')}` };
    return judge(ctx, {
      parity: missionBatch.outcomes?.[0]?.class === 'closed-with-evidence'
        && executionYield([missionBatch], at).local.implement?.mission.outputs === 1
        && Object.keys(missionBatch.outcomes[0]).sort().join() === Object.keys(rows[1] ?? {}).sort().join(),
      eachGoal: rows.length === 8 && new Set(rows.map(r => r.goal)).size === 8,
      persistedEvent: event?.outcomes?.length === rows.length,
      pr: rows.find(r => r.goal === 'PR')?.class === 'pr',
      evidence: rows.find(r => r.goal === 'EVIDENCE')?.class === 'closed-with-evidence' && rates?.outputs === 2,
      telemetry: rows[1]?.wallMin === 3 && rows[1]?.peakRssMb === 128 && rows[1]?.body === 'subagent',
      deletedGoal: rows[2]?.class === 'brain' && rows[2]?.reason === envelopes[2]!.summary && rows[2]?.peakRssMb === 64,
      timeout: rows[3]?.class === 'timeout' && rows[3]?.wallMin === 12,
      empty: rows[4]?.class === 'agent-fail' && !!rows[4]?.reason,
      permission: rows[5]?.class === 'agent-fail',
      missing: rows[6]?.class === 'lost' && !!rows[6]?.reason,
      elsewhere: rows[7]?.class === 'verified-elsewhere',
      once: w.events().filter(e => e.kind === 'batch-harvested').length === 1,
    });
  },
}, {
  id: 'CAPSULE-HARVEST-HOST-LOST', title: 'Host loss before collection preserves a lost outcome for every goal',
  async run(ctx) {
    const w = world(ctx, ['LOST', 'DELETED']);
    delete w.ledger.goals.DELETED;
    w.d.ports.readBatch = () => ({ unreachable: 'synthetic host preempted before collect' });
    w.d.ports.goingAway = () => true;
    w.save();
    nodeHarvest(w.d);
    const b = readLedger(w.d).batches.batch!;
    return judge(ctx, { lost: b.state === 'lost' && !!b.finishedAt,
      rows: b.outcomes?.length === 2 && b.outcomes.every(r => r.class === 'lost' && !!r.reason && r.wallMin === 12 && r.peakRssMb === null),
      event: JSON.stringify(w.events().find(e => e.kind === 'batch-harvested')?.outcomes) === JSON.stringify(b.outcomes) });
  },
}, {
  id: 'CAPSULE-PLACEMENT-VERIFIED-RACE', title: 'A board completion between ticks prevents a stale goal from launching',
  async run(ctx) {
    const w = world(ctx, ['VERIFIED', 'MERGED']);
    w.ledger.batches = {};
    for (const g of Object.values(w.ledger.goals)) { g.status = 'verified'; delete g.batch; }
    w.d.ports.hosts = () => [];
    w.save();
    nodePlace(w.d); // First tick leaves launch-ready rows waiting for a host.
    w.d.ports.crossStatus = () => new Map([['VERIFIED', 'verified']]);
    w.d.ports.mainSubjectsRead = () => ['Implement MERGED (#4321)'];
    nodePlace(w.d); // Concurrent board writer completed them; the persisted queue is stale.
    const after = readLedger(w.d);
    return judge(ctx, { done: Object.values(after.goals).every(g => g.status === 'done'),
      skipped: w.events().filter(e => e.kind === 'skip-already-verified').length === 2,
      noBatch: Object.keys(after.batches).length === 0 });
  },
}];
