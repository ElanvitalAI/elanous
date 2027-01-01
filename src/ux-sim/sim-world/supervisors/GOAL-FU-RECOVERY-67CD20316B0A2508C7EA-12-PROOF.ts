import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { saturatedMeter } from '../ops/fu-recovery-67cd20316b0a2508c7ea-12.js';
import { walkConductorGraph, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { splitFixture } from '../ops/fleet-decompose-launch-via-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

class RetryFailure extends Error {}

export async function recoveryProof(root: string, prState: 'OPEN' | 'CLOSED' = 'OPEN', id = 'FU-RECOVERY-67CD20316B0A2508C7EA-12', servers: 'one' | 'two' = 'two') {
  const sub = { id, title: 'Restore recovery unit', doneWhen: 'Recovery unit is placed again and harvested with its PR open',
    files: ['graphs/policies/tick-spawn.yaml'], dependsOn: [], sim: 'eln sim new ops/' + id };
  const parent = { id: 'RECOVERY-PARENT', goal: 'Restore recovery' };
  const plan = { subcells: [sub] };
  const envelope = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'mission startup failed before receipt' }] });
  let result: { first: number; second: number; paths: string[][]; views: number[]; status: string | undefined; pr: number | null | undefined; batches: string[]; trace: string[] } | undefined;
  const done = new Error('fixture completed');
  const { worker, d, trace } = await splitFixture(root, async () => {
    const before = readLedger(d).goals[id]!;
    const first = trace.filter(row => row.startsWith('sim-host:' + id + ':')).length;
    d.ports.readBatch = () => envelope;
    const retryDeps = { ...d, policy: { ...d.policy, yield: { ...d.policy.yield, capsuleShare: 0, forcedCapsule: false } } };
    d.ports.missionAvailable = () => ({ door: 'native', why: 'fixture' });
    d.ports.launchMission = (host, batch) => { trace.push(`${host}:${id}:mission:${batch}`); return { ok: true, id: 'recovery-mission' }; };
    d.ports.readMission = () => ({ status: 'running', id: 'recovery-mission' });
    const retry = await walkConductorGraph(retryDeps);
    const after = readLedger(d).goals[id]!;
    const batch = after.batch ? readLedger(d).batches[after.batch] : undefined;
    const second = after.status === 'placed' && !!after.batch && after.batch !== before.batch && batch?.executionPath === 'mission'
      ? trace.filter(row => row.startsWith('sim-host:' + id + ':')).length : 0;
    if (first !== 1 || second !== 2) throw new RetryFailure(`Recovery placements expected first=1 and second=2, observed first=${first} and second=${second}.`);
    // Synthetic servers, PRs, doctor and card delivery enter only through conductor ports.
    const views: number[] = [], mail: { id: string; body: string }[] = [];
    d.ports.hosts = () => servers === 'two' ? ['sim-host', 'sim-host-2'] : ['sim-host'];
    d.ports.mail = (key, _from, _to, body) => { mail.push({ id: key, body }); return true; };
    d.ports.prView = pr => { views.push(pr); return { state: prState, isDraft: false, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', branch: 'sim/recovery' }; };
    d.ports.readMission = () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=50101 head=aaaaaaaaaaaa` });
    const harvest = await walkConductorGraph(retryDeps);
    const initial = readLedger(d).goals[id]!;
    const check = (what: string, expected: unknown, actual: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new RetryFailure(`${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}.`);
    };
    check(`${prState} PR was viewed`, true, views.includes(50101));
    if (prState === 'CLOSED') {
      check('CLOSED first round waits for the doctor', ['autopsy', 'cause-unnamed', 1], [initial.status, initial.wait?.code, mail.filter(m => m.id.startsWith(`cause-unnamed:${id}:`)).length]);
      const firstHost = initial.host;
      const firstLine = initial.summary!.trim().split('\n').at(-1)!;
      retryDeps.now = new Date(+retryDeps.now + (retryDeps.policy.autopsy.causeUnnamedRetryHours + 1) * 3600000);
      d.ports.readMission = () => ({ status: 'running', id: 'synthetic-retry' });
      const due = await walkConductorGraph(retryDeps);
      check('expired wait goes through autopsy without another failure', true, due.path.includes('autopsy') && due.outcomes[due.path.indexOf('harvest')] === 'cause-due');
      const next = readLedger(d).goals[id]!;
      let cause = `no other server: ${firstLine}`;
      if (servers === 'two') {
        check('CLOSED retry runs on another server', ['placed', 'sim-host-2', true], [next.status, next.host, next.host !== firstHost]);
        cause = 'synthetic second failure last line';
        d.ports.readMission = () => ({ status: 'failed', summary: `synthetic body stopped\n${cause}` });
        await walkConductorGraph(retryDeps);
      }
      const ended = readLedger(d).goals[id]!;
      check('CLOSED ends with its nonempty cause and no PR', ['carded', servers === 'two' ? 'cause-unnamed' : 'no-other-server', cause, true, true], [ended.status, ended.cls, ended.why, ended.pr === undefined, !!cause]);
      check('CLOSED writes its card', true, mail.some(m => m.id.startsWith(`fleet-card:${id}:`) && m.body.includes(cause)));
      check('CLOSED asks the doctor once', 1, mail.filter(m => m.id.startsWith(`cause-unnamed:${id}:`)).length);
    } else {
      check('OPEN ends with its PR', ['done', 50101], [initial.status, initial.pr]);
    }
    const goal = readLedger(d).goals[id]!;
    const pinned = JSON.stringify(goal);
    await walkConductorGraph(retryDeps);
    check(`${prState} ended goal stays unchanged on another round`, pinned, JSON.stringify(readLedger(d).goals[id]));
    result = { first, second, paths: [retry.path, harvest.path], views, status: goal.status, pr: goal.pr, batches: [before.batch!, after.batch!], trace: [...trace] };
    throw done;
  });
  const registered = await worker.register(sub, parent, plan);
  if (!registered.ok) throw new Error(registered.detail);
  try { await worker.runSubCell(sub, 1, parent, plan); } catch (error) { if (error !== done) throw error; }
  if (!result) throw new Error('Fixture did not observe harvest');
  return result;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-67CD20316B0A2508C7EA-12-PROOF',
  title: 'Recovery unit retries its failed capsule and is harvested with an open PR',
  async run(ctx) {
    const meterRoot = join(ctx.universeRoot, 'meter');
    mkdirSync(meterRoot, { recursive: true });
    const meter = await saturatedMeter(meterRoot);
    ctx.recorder.event('recovery.meter', meter);
    if (meter.starts.join(',') !== 'ordinary-holder,stage-meter' || !meter.occupied || !meter.capped || !meter.launched || !meter.refreshed ||
      meter.stamp.at !== '2026-12-21T07:30:00.000Z' || meter.stamp.metrics !== 1)
      return simWorldFailure(`Meter expected starts=ordinary-holder,stage-meter, occupied=capped=launched=refreshed=true, at=2026-12-21T07:30:00.000Z, metrics=1; observed ${JSON.stringify(meter)}.`);
    try {
      const observed = await recoveryProof(ctx.universeRoot);
      ctx.recorder.event('recovery.retry-harvest', observed);
      if (observed.first !== 1 || observed.second !== 2 || observed.batches[0] === observed.batches[1] || observed.paths[0].join(',') !== 'read,route,harvest,pr-book,autopsy,execution,place,cards,pregate,pass,report') return simWorldFailure('Recovery unit was not placed again after its first capsule failed', JSON.stringify(observed));
      const closed = await recoveryProof(ctx.universeRoot, 'CLOSED');
      ctx.recorder.event('recovery.closed-pr', closed);
      if (!observed.views.includes(50101) || observed.status !== 'done' || observed.pr !== 50101 || !closed.views.includes(50101) || closed.status !== 'carded' || closed.pr !== undefined)
        return simWorldFailure(`PR harvest expected OPEN=done/50101 and CLOSED=carded/undefined, both viewed 50101; observed OPEN=${observed.status}/${observed.pr} views=${observed.views} and CLOSED=${closed.status}/${closed.pr} views=${closed.views}.`, JSON.stringify({ observed, closed }));
      return { ok: true };
    } catch (error) {
      if (error instanceof RetryFailure) return simWorldFailure(error.message);
      throw error;
    }
  },
}];
