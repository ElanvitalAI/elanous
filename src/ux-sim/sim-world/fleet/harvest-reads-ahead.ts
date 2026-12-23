// HARVEST-READS-AHEAD — the harvest asked one host after the other while it held the ledger, so a freed seat waited for all of them (12-23).
// Fake device = the fleet's ports of FLEET-PLACE-IN-TWO-MINUTES and hosts that answer late or never. Real code = runConductorNode('harvest') and
// ('refill') with their ledger turns, readBeforeTurn, readAhead, batchAhead, batchSteps with the shared readBatchScript ⊕ the real fleet-conductor.yaml.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchSteps, readAhead, type HostAnswer } from '../../../kit/fleet-conductor/read-ahead.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { batchRow, goal, world } from './fleet-place-in-two-minutes.js';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
/** A world whose hosts answer through `say` (null = still running), after the wait it returns. */
function late(root: string, name: string, o: Parameters<typeof world>[2], say: (host: string, batch: string) => { afterMs: number; ended: boolean }) {
  const w = world(root, name, o), p = loadFleetConductorPolicy().placement.readAhead, seen = { inTurn: [] as string[], ahead: [] as string[], now: 0, most: 0, held: 0 };
  const ports = w.d('x').ports as { -readonly [K in keyof ConductorPorts]: ConductorPorts[K] }, own = ports.readBatch;
  ports.readBatch = (host, id, gateway) => { seen.inTurn.push(id); return own(host, id, gateway); };
  ports.readAhead = rows => readAhead(rows, p, async (host, cmd): Promise<HostAnswer> => {
    const id = rows.find(b => cmd.includes(`work/${b.id}`))!.id, a = say(host, id);
    seen.ahead.push(id); seen.most = Math.max(seen.most, ++seen.now);
    if (turnHolder(w)) seen.held++;
    await sleep(a.afterMs); seen.now--;
    const envelopes = readLedger(w).batches[id]!.goals.map(g => ({ id: g, state: 'failed', summary: 'tests failed' }));
    return { status: 0, stdout: a.ended ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes }) : '' };
  }, b => ({ kind: 'batch', steps: batchSteps(`work/${b.id}`, b.id) }));
  const change = (id: string, to: Record<string, unknown>) => { const l = readLedger(w); Object.assign(l.batches[id]!, to); writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify(l)); };
  return { ...w, asked: seen, change, state: (id: string) => readLedger(w).batches[id]!.state };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARVEST-READS-AHEAD',
  title: 'the hosts are asked all at once before the ledger is held, and an old answer never decides about a changed batch',
  async run(ctx) {
    const fail = (why: string, x?: unknown) => simWorldFailure(x === undefined ? why : `${why} · ${JSON.stringify(x).slice(0, 500)}`), ids = [1, 2, 3, 4];

    // C1 · four slow hosts: all asked at the same time, nobody holds the ledger meanwhile, and nothing is asked again inside the turn
    const a = late(ctx.universeRoot, 'c1', { hosts: ids.map(n => `h${n}`), goals: ids.map(n => goal(`G-${n}`, 'placed', `B${n}`)), batches: ids.map(n => batchRow(`B${n}`, [`G-${n}`], `h${n}`)) },
      (_, id) => ({ afterMs: 400, ended: id !== 'B4' }));
    await runConductorNode('harvest', a.d('main'));
    if (a.asked.most !== 4 || a.asked.held) return fail('the hosts were not asked together outside the turn', a.asked);
    if (a.asked.inTurn.length) return fail('a host was asked again while the ledger was held', a.asked.inTurn);
    if (ids.map(n => a.state(`B${n}`)).join() !== 'harvested,harvested,harvested,placed') return fail('the answers were not used', ids.map(n => a.state(`B${n}`)));

    // C2 · a refill harvests B1 and fills its seat while the run is still asking: the run does not harvest B1 a second time
    const b = late(ctx.universeRoot, 'c2', { hosts: ['h1', 'h2'], goals: [goal('G-1', 'placed', 'B1'), goal('G-2', 'placed', 'B2'), goal('G-3', 'verified')], batches: [batchRow('B1', ['G-1']), batchRow('B2', ['G-2'], 'h2')] },
      (_, id) => ({ afterMs: id === 'B2' ? 1_500 : 50, ended: true }));
    b.seen.ended = ['B1'];
    const run = runConductorNode('harvest', b.d('main'));
    await sleep(200);
    const mid = await b.refill(1);
    if (mid.outcome !== 'placed' || b.asked.now !== 1) return fail('the freed seat waited for the slow host', { mid, asked: b.asked });
    const once = readFileSync(join(b.dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"B1"') && !l.includes('"refill"')).length, before = readLedger(b).goals['G-1'];
    await run;
    const again = readFileSync(join(b.dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"B1"') && !l.includes('"refill"')).length;
    if (again !== once || JSON.stringify(readLedger(b).goals['G-1']) !== JSON.stringify(before)) return fail('one batch was harvested by two rounds', { once, again, before, after: readLedger(b).goals['G-1'] });
    if (b.state('B2') !== 'harvested') return fail('the run did not harvest its own batch', b.state('B2'));

    // C3 · B1 is placed anew while its old answer is on its way: the old «ended» is dropped and the batch is asked again in the turn
    for (const [what, to] of [['placed again', { at: new Date().toISOString() }], ['moved', { host: 'h2' }], ['another mission', { missionId: 'm-2' }]] as const) {
      const c = late(ctx.universeRoot, `c3-${what.replaceAll(' ', '-')}`, { hosts: ['h1', 'h2'], goals: [goal('G-1', 'placed', 'B1')], batches: [batchRow('B1', ['G-1'])] }, () => ({ afterMs: 300, ended: true }));
      const round = runConductorNode('harvest', c.d('main'));
      await sleep(100); c.change('B1', to); await round;
      if (c.state('B1') !== 'placed' || c.asked.inTurn.join() !== 'B1') return fail(`an old answer decided about a batch that was ${what}`, { state: c.state('B1'), asked: c.asked });
    }

    // E1 · questions that cannot be asked ahead cost nothing: the harvest asks in its turn as before
    const e = late(ctx.universeRoot, 'e1', { goals: [goal('G-1', 'placed', 'B1')], batches: [batchRow('B1', ['G-1'])] }, () => { throw new Error('no connection'); });
    e.seen.ended = ['B1'];
    await runConductorNode('harvest', e.d('main'));
    if (e.state('B1') !== 'harvested' || e.asked.inTurn.join() !== 'B1' || e.events('harvest-read-ahead')[0]?.answered !== 0) return fail('a batch without an early answer was not harvested', { state: e.state('B1'), asked: e.asked });
    ctx.recorder.event('harvest:read-ahead', { together: a.asked.most, inTurn: a.asked.inTurn.length });
    return { ok: true };
  },
}];
