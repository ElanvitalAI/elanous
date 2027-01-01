// PREPARED-AFTER-THE-PLACE-IS-TAKEN — 12-29: 45% of the time the fleet's ledger was held for placing went into fetching saved work and checking texts. Both wait now until the ledger is free.
// Real placement, real start and real ledger; the servers, the fetch and the check are played.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askCutOffLaunches, launchFilePath, nodePlace, readLedger, runPendingLaunches, saveLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { endTurn, tryTurn, turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { fleetInflight } from '../../../kit/stage-slots/live.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { makeWorld } from './FLEET-LAUNCH-OUTSIDE-THE-TURN.js';
import { goal } from './fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'PREPARED-AFTER-THE-PLACE-IS-TAKEN', MAIN = 'a'.repeat(40), SAVED = 'b'.repeat(40), MIN = 60_000;
type Check = NonNullable<ConductorPorts['capsulePreflight']>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'Saved work is fetched and texts are checked after the ledger is free, and a refused start gives everything back',
  async run(ctx) {
    const make = (name: string, goals: GoalRow[], hosts = ['desk'], prepareSec = 60) => {
      const w = makeWorld(ctx.universeRoot, name, hosts, { goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} });
      const started: { host: string; goals: { id: string; base?: string }[] }[] = [], inTurn: string[] = [], texts: Record<string, string> = {}, waits: Record<string, string> = {};
      const x = { launch: async (): Promise<unknown> => ({ ok: true, detail: 'started' }), check: 0, prepare: async (): Promise<{ main?: string }> => ({ main: MAIN }), asked: 0 };
      const d = (): ConductorDeps => {
        const was = w.deps(), held = (what: string): void => { if (turnHolder(was)) inTurn.push(what); };
        return { ...was, deferLaunch: true, policy: { ...was.policy, placement: { ...was.policy.placement, launchPrepareSec: prepareSec } }, ports: { ...was.ports,
          prepareProofs: () => { held('files'); return x.prepare(); },
          capsulePreflight: ((_h, rows) => { if (rows.length) { held('check'); x.check++; } return { placement: null, base: MAIN, goals: Object.fromEntries(rows.flatMap(g => texts[g.id] ? [[g.id, texts[g.id]!]] : [])), retry: Object.fromEntries(rows.flatMap(g => waits[g.id] ? [[g.id, waits[g.id]!]] : [])) }; }) as Check,
          readBatch: () => { x.asked++; return null; },
          launch: ((host: string, _b: string, rows: { id: string; base?: string }[]) => { started.push({ host, goals: rows }); return x.launch(); }) as unknown as ConductorPorts['launch'],
        } as ConductorPorts };
      };
      // As the round does it: the place in the turn, the rest when the turn is over.
      const place = (more: Partial<ConductorDeps> = {}): LaunchJob[] => { const now = { ...d(), ...more }; assert.ok(tryTurn(now)); try { return (nodePlace(now).queuedLaunches ?? []) as LaunchJob[]; } finally { endTurn(now); } };
      const pass = async (): Promise<string[]> => { const jobs = place(); await runPendingLaunches(d(), jobs); return jobs.flatMap(j => j.capsuleArgs?.goals.map(g => g.id) ?? []); };
      const events = (): { kind: string; cell?: string }[] => readFileSync(join(w.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string });
      return { ...w, w, x, d, place, pass, started, inTurn, texts, waits, events, row: (id: string) => readLedger(d()).goals[id]!, busy: () => [...fleetInflight(readLedger(d())).values()].flat().length };
    };

    // C1: the place is written before anything is fetched or checked, and the body starts from the commit that was checked.
    {
      const a = make('one', [goal('A', 'verified')]), jobs = a.place();
      assert.equal(jobs.length, 1); assert.deepEqual([a.x.check, a.row('A').status], [0, 'placed'], 'the check ran while the ledger was held');
      await runPendingLaunches(a.d(), jobs);
      assert.deepEqual(a.inTurn, []); assert.equal(a.x.check, 1); assert.equal(a.started[0]!.goals[0]!.base, MAIN);
      assert.equal(existsSync(launchFilePath(a.d(), jobs[0]!.batchId)), false); assert.ok(a.events().some(e => e.kind === 'start-prepared'));
    }
    // C2: the text is refused: no body, the server is free for the next goal at once, and the goal is written anew. The same refusal again is a card, not a third place.
    {
      const b = make('text', [{ ...goal('A', 'verified'), ...{ priority: 'P0' } }, { ...goal('B', 'verified'), ...{ priority: 'P1' } }]);
      b.texts.A = 'goal lint (test-file): no test is named';
      const first = await b.pass(); assert.equal(first.length, 1); if (first[0] === 'B') throw new Error('the scene needs A in front');
      assert.deepEqual([b.started.length, b.busy(), b.row('A').status, b.row('A').batch, b.row('A').attempts], [0, 0, 'routed', undefined, 0]);
      assert.deepEqual(await b.pass(), ['B'], 'the server did not become free'); assert.equal(b.started.length, 1);
      const l = readLedger(b.d()); for (const x of Object.values(l.batches)) if (x.state === 'placed') x.state = 'harvested';
      Object.assign(l.goals.A!, { status: 'verified', goal: 'written anew' }); l.goals.B!.status = 'done' as GoalRow['status']; saveLedger(b.d(), l);
      assert.deepEqual(await b.pass(), ['A']); assert.equal(b.row('A').status, 'card', 'the same refusal twice goes to a person'); assert.deepEqual(await b.pass(), []);
    }
    // C3: what it starts from is not there. The goal waits longer each time, so in an hour of rounds it takes few places; the first start that works ends the count.
    {
      const c = make('wait', [goal('A', 'verified')]); c.waits.A = 'proof-base-unavailable: cannot read or prepare the body base';
      let places = 0; for (let i = 0; i < 60; i++) { places += (await c.pass()).length; assert.equal(c.busy(), 0); c.advanceMs(MIN); }
      assert.ok(places >= 3 && places <= 6, `${places} places in an hour`); assert.equal(c.started.length, 0); assert.deepEqual([c.row('A').status, c.row('A').attempts, c.row('A').triedHosts], ['verified', 0, []]);
      delete c.waits.A; c.advanceMs(31 * MIN); assert.deepEqual(await c.pass(), ['A']); assert.equal(c.started.length, 1); assert.equal(c.row('A').startWait, undefined);
    }
    // C4: preparing has its own time. Past it nothing starts; a start that was sent is not cut by it.
    {
      const e = make('late', [goal('A', 'verified')], ['desk'], 1); e.x.prepare = () => new Promise(() => { /* never */ });
      await e.pass(); assert.equal(e.started.length, 0); assert.match(e.row('A').startWait!.why, /not ready to start/u); assert.equal(e.busy(), 0);
      const f = make('slow', [goal('A', 'verified')], ['desk'], 1); f.x.launch = async () => { await new Promise(r => setTimeout(r, 1_500)); return { ok: true, detail: 'started' }; };
      await f.pass(); assert.deepEqual([f.started.length, f.row('A').status, f.busy()], [1, 'placed', 1]);
    }
    // C5: the round dies after it wrote the place. No server knows of the start, so none is asked, and the goal is in line again.
    {
      const g = make('dies', [goal('A', 'verified')]), jobs = g.place({ launchInChild: true }), l = readLedger(g.d());
      Object.assign(l.batches[jobs[0]!.batchId]!.launching!, { pid: 2 ** 30 }); saveLedger(g.d(), l);
      const d = askCutOffLaunches(g.d()); assert.equal(g.x.asked, 0); nodePlace({ ...d, only: new Set(['nothing']) });
      assert.deepEqual([g.row('A').status, g.busy()], ['verified', 0]); assert.deepEqual(await g.pass(), ['A']);
    }
    // C6: saved work that headquarters cannot fetch: the work is kept for the next try. One that is broken for good is given up, and the goal starts from main.
    {
      const checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
      for (const broken of [false, true]) {
        const h = make(`fetch-${broken}`, [{ ...goal('A', 'verified'), ...{ cls: 'infra' } }]), file = join(h.dir, 'checkpoints.json'); let sent = 0;
        writeFileSync(file, JSON.stringify({ hosts: {}, goals: { A: { goal: 'A', host: 'gone', ref: 'refs/x', head: SAVED, base: MAIN, reason: 'interval', at: h.d().now.toISOString() } } }));
        const d = (): ConductorDeps => { const o = h.d(); return { ...o, checkpoint, ports: { ...o.ports, seedResume: () => { sent++; return { ok: true, ref: 'r' }; }, fetchToHq: async () => { if (turnHolder(o)) h.inTurn.push('fetch'); return { ok: false, detail: 'no such object', ...(broken ? { broken: true as const } : {}) }; } } }; };
        const go = async () => { const jobs = nodePlace(d()).queuedLaunches as LaunchJob[] ?? []; await runPendingLaunches(d(), jobs); return jobs.length; };
        assert.equal(await go(), 1); assert.deepEqual([h.started.length, sent, h.row('A').status, h.row('A').resumedFrom, h.inTurn.length], [0, 0, 'verified', undefined, 0]);
        assert.equal(!!(JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, unknown> }).goals.A, !broken);
        assert.equal(await go(), broken ? 1 : 0); assert.equal(h.started.length, broken ? 1 : 0);
      }
    }
    // C7: one brain for two servers. The refused start gives the brain back too, so the next goal gets it.
    {
      const k = make('brain', [{ ...goal('A', 'verified'), ...{ priority: 'P0' } }, { ...goal('B', 'verified'), ...{ priority: 'P1' } }], ['one', 'two']), sent: string[] = [];
      writeFileSync(join(k.dir, 'execution.json'), JSON.stringify({ run: k.d().runId, paths: { local: { implement: 'mission' }, spot: { implement: 'mission' } }, limited: {} }));
      const d = (): ConductorDeps => { const o = k.d(); return { ...o, policy: { ...o.policy, board: { ...o.policy.board, askShare: undefined, buildShareMin: undefined, measureShare: undefined }, mix: { ...o.policy.mix, featureShare: 0, stageShare: undefined }, yield: { ...o.policy.yield, explorationShare: 0, forcedCapsule: false } }, ports: { ...o.ports, missionAvailable: () => ({ door: 'relay', why: 'sim' }), prepareRelayMission: () => ({ ok: true, url: 'http://relay.example' }),
        relaySeats: () => ({ errors: [], policy: { enabled: true, order: ['one-brain'], backends: { 'one-brain': { enabled: true, payer: 'sim', maxSessions: 1 } } } }),
        launchMission: (h: string) => { sent.push(h); return { ok: true, id: 'm' }; }, readMission: () => ({ status: 'running', id: 'm' }) } as unknown as ConductorPorts }; };
      const go = async () => { const jobs = nodePlace(d()).queuedLaunches as LaunchJob[] ?? []; await runPendingLaunches(d(), jobs); return jobs.length; };
      k.texts.A = 'goal lint (test-file): no test is named';
      assert.equal(await go(), 1, `one brain, one start: ${JSON.stringify(Object.values(readLedger(d()).batches).map(b => [b.host, b.goals, b.executionPath, b.relayBackend, b.missionDoor]))}`); assert.deepEqual([sent.length, k.busy()], [0, 0]);
      assert.equal(await go(), 1, 'the brain was not given back'); assert.equal(sent.length, 1); assert.equal(k.row('B').status, 'placed');
      assert.equal(await go(), 0);
    }
    // E1: the way back is one value: with 0 the check is in the round, as it was.
    {
      const o = make('back', [goal('A', 'verified')], ['desk'], 0), jobs = o.place(); assert.deepEqual(o.inTurn, ['check']); assert.equal(jobs[0]!.prepare, undefined); assert.equal(jobs[0]!.capsuleArgs!.goals[0]!.base, MAIN);
    }
    return { ok: true };
  },
}];
