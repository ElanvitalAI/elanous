import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { guardianDef } from '../../../guardian-agent/def.js';
import { routePath } from '../../../guardian-agent/live.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fireReceiptsPath, fireStatePath, readFireState } from '../../../kit/fire/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const incident = new Date('2026-12-13T15:58:00Z');
const minute = 60_000;

function rig(stateRoot: string) {
  const desk = join(stateRoot, 'gate-desk');
  const res = join(stateRoot, 'res');
  mkdirSync(desk, { recursive: true });
  mkdirSync(join(res, 'spot-workers'), { recursive: true });
  const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const route = routePath(stateRoot);
  const readRoute = (): { host: string | null; why: string; ranked: Array<{ host: string; ratio: number }> } | null =>
    existsSync(route) ? JSON.parse(readFileSync(route, 'utf8')) : null;
  const posts: string[] = [];
  const calls: string[][] = [];
  let probes: HostProbe[] = [];
  let doorOk = true;
  const ledger = resourceLedgerPath(stateRoot);
  const host = (name: string, health: string, at = incident, roles = ['test', 'hand']) => recordWorldEvents([{
    event: 'world-actor', at: at.toISOString(), by: 'GUARDIAN',
    actor: { id: `host:${name}`, kind: 'host', host: name, registered: true, mode: 'owner', meta: { registryHealth: health, roles } },
  }], ledger);
  const lines = (file: string, rows: readonly object[]) =>
    appendFileSync(join(desk, file), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const lane = (room: number, oldestAgeMin: number, at: Date) =>
    writeFileSync(join(desk, 'last-scale.json'), JSON.stringify({ at: at.toISOString(), lanes: [{ lane: 'test-run', room, oldestAgeMin }] }));
  const fleet = (state: 'onboarding' | 'ready') =>
    writeFileSync(join(res, 'spot-workers', 'fleet.json'), JSON.stringify({
      workers: ['host-spot-a', 'host-spot-b'].map(host => ({ host, state, stateAt: '2026-12-13T11:58:00Z' })),
    }));
  const post: PulseDeps['post'] = (key) => posts.push(key);
  const pulse = (now = incident) => runResidentPulse({
    stateRoot, now, memory, onlySub: 'neuron', probes: () => probes, resRoot: () => res,
    credentials: () => [], scanSecrets: () => [], fuelSnapshot: () => null, refreshFuel: () => {}, supervisors: () => [],
    heavy: () => ({
      view: { now, probes, procs: new Map(), registry: new Map(), ready: null, hands: null },
      ports: { memory, post, writeRoute: value => writeFileSync(route, JSON.stringify(value)), kill: () => ({ killed: [], skipped: [] }), audit: () => {} },
      close: () => {},
    }),
    beat: () => {}, post,
    fireExec: argv => { calls.push([...argv]); return { ok: doorOk, line: doorOk ? 'recorded at process boundary' : 'spawn failed' }; },
  });
  const state = () => readFireState(fireStatePath(stateRoot, GUARDIAN_ID, 'neuron'));
  const gate = () => state().fires.find(f => f.comp === 'gate:all');
  const load = (values: Record<string, number>) => {
    probes = Object.entries(values).map(([host, load1]) => ({ host, load1, ncpu: 10, reachable: true }));
  };
  const receipts = () => readFileSync(fireReceiptsPath(stateRoot, GUARDIAN_ID), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { host, lines, lane, fleet, pulse, state, gate, load, readRoute, posts, calls, receipts, ledger, failDoor: () => { doorOk = false; } };
}

function incidentRows(w: ReturnType<typeof rig>) {
  w.host('host-a', 'down');
  w.fleet('onboarding');
  w.lane(9, 44, incident);
  w.lines('capacity.jsonl', [
    { v: 1, type: 'request', lane: 'test-run', at: '2026-12-13T15:48:00Z', reason: { room: 23, oldestAgeMin: 5 } },
    { v: 1, type: 'request', lane: 'test-run', at: incident.toISOString(), reason: { room: 9, oldestAgeMin: 44 } },
  ]);
  w.lines('events.jsonl', Array.from({ length: 75 }, (_, i) => ({
    at: incident.toISOString(), ev: 'failed', id: `stale-pr-${i}`, host: 'host-a', why: 'Invalid PR facts job inputs',
  })));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-CAPACITY-LOSS-LADDER',
  title: 'Capacity loss uses the recovery ladder and stops once the ledgers recover',
  async run(ctx) {
    const w = rig(ctx.universeRoot);
    const spec = guardianDef().subs.find(s => s.id === 'neuron')?.fire;
    ok(spec);
    for (const id of ['host-heal', 'stuck-onboard-resolve', 'spot-scale-retry', 'local-host-maint-rejoin', 'fire-card']) ok(spec.actions[id]?.undo.trim(), id);
    const later = (n: number) => new Date(incident.getTime() + n * spec.recoverCheckMin * minute);
    incidentRows(w);
    w.pulse();
    equal(w.gate()?.cause, 'capacity-loss');
    deepStrictEqual(w.gate()?.done, ['host-heal']);
    // The host owner's repair appears as a new world-ledger row and a current gate snapshot.
    w.host('host-a', 'ready', later(1));
    w.lane(23, 2, later(1));
    w.pulse(later(1));
    deepStrictEqual(w.gate()?.done, ['host-heal', 'stuck-onboard-resolve']);
    deepStrictEqual(w.calls.map(call => call.slice(0, 4)), [
      ['eln', 'res', 'onboard', 'host-spot-a'], ['eln', 'res', 'onboard', 'host-spot-b'],
    ]);
    w.fleet('ready');
    w.lane(23, 0, later(2));
    w.pulse(later(2));
    equal(w.gate()?.status, 'recovered');
    equal(w.posts.filter(key => key.endsWith(':card')).length, 0);
    ctx.recorder.event('capacity-recovery', { rungs: w.gate()?.done, status: w.gate()?.status });

    const remainingRungs = [
      ['host-heal'],
      ['host-heal', 'stuck-onboard-resolve', 'spot-scale-retry'],
      ['host-heal', 'stuck-onboard-resolve', 'spot-scale-retry', 'local-host-maint-rejoin'],
    ];
    for (const [index, expected] of remainingRungs.entries()) {
      const recovering = rig(join(ctx.universeRoot, `recovery-${index}`));
      incidentRows(recovering);
      for (let i = 0; i < expected.length; i++) recovering.pulse(later(i));
      deepStrictEqual(recovering.gate()?.done, expected);
      const check = later(expected.length);
      recovering.host('host-a', 'ready', check);
      recovering.fleet('ready');
      recovering.lane(23, 0, check);
      recovering.pulse(check);
      equal(recovering.gate()?.status, 'recovered');
      deepStrictEqual(recovering.gate()?.done, expected);
      equal(recovering.posts.filter(key => key.endsWith(':card')).length, 0);
    }

    const persistent = rig(join(ctx.universeRoot, 'persistent'));
    incidentRows(persistent);
    persistent.failDoor();
    for (let i = 0; i <= 4; i++) persistent.pulse(later(i));
    deepStrictEqual(persistent.gate()?.done, ['host-heal', 'stuck-onboard-resolve', 'spot-scale-retry', 'local-host-maint-rejoin', 'fire-card']);
    equal(persistent.gate()?.status, 'exhausted');
    equal(persistent.posts.filter(key => key.endsWith(':card')).length, 1);
    return { ok: true };
  },
}, {
  id: 'GUARDIAN-CAPACITY-LOSS-LADDER-EDGES',
  title: 'Invalid jobs stay out of host overload, and route-away excludes unavailable hosts',
  async run(ctx) {
    const invalid = rig(join(ctx.universeRoot, 'invalid'));
    invalid.lines('events.jsonl', Array.from({ length: 75 }, (_, i) => ({
      at: incident.toISOString(), ev: 'failed', host: 'host-a',
      why: i % 2 ? 'invalid-commit: timeout' : 'Invalid PR facts job inputs: timed out',
    })));
    invalid.pulse();
    equal(invalid.state().comps['host:host-a'], undefined);
    equal(invalid.gate()?.cause, 'defect');

    const routing = rig(join(ctx.universeRoot, 'route'));
    routing.load({ 'host-hot': 80, 'host-down': 0, 'host-held': 1, 'host-unknown': 2, 'host-unmeasured': 3, 'host-ready': 4 });
    routing.host('host-hot', 'ready');
    routing.host('host-down', 'down', incident, []);
    routing.host('host-held', 'quarantine', incident, []);
    routing.host('host-unmeasured', '');
    routing.host('host-ready', 'ready');
    for (let i = 0; i < 5; i++) routing.pulse(new Date(incident.getTime() + i * minute));
    equal(routing.state().fires.find(f => f.comp === 'host:host-hot')?.cause, 'host-overload');
    const route = routing.readRoute();
    equal(route?.host, 'host-ready');
    deepStrictEqual(route?.ranked.map(row => row.host), ['host-ready']);

    for (const broken of [false, true]) {
      const fallback = rig(join(ctx.universeRoot, broken ? 'broken-route' : 'absent-route'));
      if (broken) {
        fallback.host('host-hot', 'ready');
        writeFileSync(fallback.ledger, '{broken}\n');
      }
      fallback.load({ 'host-hot': 80, 'host-other': 0 });
      for (let i = 0; i < 5; i++) fallback.pulse(new Date(incident.getTime() + i * minute));
      const recorded = fallback.readRoute();
      if (broken) equal(recorded, null);
      else {
        equal(recorded?.host, 'host-other');
        ok(recorded?.why.includes('ledger-absent'));
      }
      const receipt = fallback.receipts().find(row => row.action === 'route-away');
      equal(receipt?.ok, !broken);
      ok(receipt?.line.includes(broken ? 'ledger-unobservable' : 'ledger-absent'));
      if (broken) ok(fallback.receipts().some(row => row.action === 'input-cut'));
    }

    const flood = rig(join(ctx.universeRoot, 'flood'));
    flood.lines('events.jsonl', Array.from({ length: 75 }, () => ({ at: incident.toISOString(), ev: 'busy' })));
    flood.pulse();
    equal(flood.gate()?.cause, 'input-flood');

    const defect = rig(join(ctx.universeRoot, 'defect'));
    mkdirSync(join(ctx.universeRoot, 'defect', 'land-graph'), { recursive: true });
    writeFileSync(join(ctx.universeRoot, 'defect', 'land-graph', 'ledger.jsonl'), Array.from({ length: 75 }, () => JSON.stringify({
      at: incident.toISOString(), event: 'refused', why: 'same rejection',
    })).join('\n'));
    defect.pulse();
    equal(defect.gate()?.cause, 'defect');
    return { ok: true };
  },
}, {
  id: 'GUARDIAN-CAPACITY-LOSS-LADDER-EVENT',
  title: 'December 13 synthetic ledger rows reach the resident neuron entry point',
  async run(ctx) {
    const w = rig(ctx.universeRoot);
    incidentRows(w);
    w.pulse();
    const fire = w.gate();
    equal(fire?.cause, 'capacity-loss');
    deepStrictEqual(fire?.done, ['host-heal']);
    deepStrictEqual(fire?.events.filter(e => e.input !== 'red-all').map(e => e.input), [
      'lane-host-down', 'room-drop', 'queue-age', 'spot-stuck', 'spot-stuck',
    ]);
    equal(w.state().comps['host:host-a']?.v ?? 0, 0);
    const spec = guardianDef().subs.find(s => s.id === 'neuron')?.fire;
    ok(spec?.recoverObservation);

    // HOST: residual load clears before the lane host comes back.
    const down = rig(join(ctx.universeRoot, 'host'));
    down.host('host-a', 'down');
    down.load({ 'host-a': 80 });
    const hostFire = () => down.state().fires.find(f => f.comp === 'host:host-a');
    for (let i = 0; i < 5; i++) down.pulse(new Date(incident.getTime() + i * minute));
    equal(hostFire()?.cause, 'capacity-loss');
    deepStrictEqual(hostFire()?.done, ['host-heal']);
    down.load({});
    down.pulse(new Date(hostFire()!.checkAt));
    equal(hostFire()?.status, 'acting');
    const hostCheck = new Date(hostFire()!.checkAt);
    down.host('host-a', 'ready', hostCheck);
    down.pulse(hostCheck);
    equal(hostFire()?.status, 'recovered');

    // UNOBSERVABLE: each broken source independently holds the gate fire open.
    for (const source of ['ledger', 'snapshot', 'fleet']) {
      const root = join(ctx.universeRoot, source);
      const blind = rig(root);
      blind.host('host-a', 'down');
      blind.fleet('ready');
      blind.lane(23, 0, incident);
      blind.pulse();
      const check = new Date(blind.gate()!.checkAt);
      blind.host('host-a', 'ready', check);
      blind.lane(23, 0, check);
      const badPath = source === 'ledger' ? blind.ledger
        : source === 'snapshot' ? join(root, 'gate-desk', 'last-scale.json')
        : join(root, 'res', 'spot-workers', 'fleet.json');
      writeFileSync(badPath, '{broken}\n');
      blind.pulse(check);
      equal(blind.gate()?.status, 'acting', source);
      deepStrictEqual(blind.gate()?.done, ['host-heal'], source);
      equal(blind.posts.filter(key => key.endsWith(':card')).length, 0);
      ok(blind.receipts().some(row => row.outcome === 'unobservable'));
      const cardAt = new Date(check.getTime() + spec.recoverObservation.cardAfterMin * minute);
      blind.pulse(cardAt);
      blind.pulse(new Date(cardAt.getTime() + minute));
      equal(blind.posts.filter(key => key.endsWith(':card')).length, 1, source);
      equal(blind.gate()?.status, 'acting', source);
      if (source === 'ledger') writeFileSync(badPath, '');
      const restoredAt = new Date(cardAt.getTime() + 2 * minute);
      blind.host('host-a', 'ready', restoredAt);
      blind.fleet('ready');
      blind.lane(23, 0, restoredAt);
      blind.pulse(restoredAt);
      equal(blind.gate()?.status, 'recovered', source);
    }
    ctx.recorder.event('capacity-ignition', { cause: fire?.cause, firstRung: fire?.done[0] });
    return { ok: true };
  },
}];
