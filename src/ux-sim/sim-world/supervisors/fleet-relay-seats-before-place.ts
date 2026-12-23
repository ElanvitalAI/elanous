// FLEET-RELAY-SEATS-BEFORE-PLACE: exercise the real fleet placement door with fake hosts and relay policy.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type BatchRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-22T00:00:00.000Z';
const backend = { id: 'sim', route: 'sim', payer: 'sim', enabled: true, maxSessions: 8 };
const relay = { ...RELAY_OFF, enabled: true, order: ['sim'], backends: { sim: backend } };

function scene(root: string, native: boolean, capsules: number, split = false, both = false) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const goal: GoalRow = { id: 'CELL', title: 'Cell', version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Implement and commit.' };
  const batches: Record<string, BatchRow> = {};
  for (let i = 0; i < 5; i++) batches[`m${i}`] = { id: `m${i}`, host: `other-${i}`, goals: [], at, state: 'placed', account: null, executionPath: 'mission', missionDoor: 'relay', hostClass: 'local', ...(split ? { relayBackend: 'sim' } : {}) };
  for (let i = 0; i < capsules; i++) batches[`c${i}`] = { id: `c${i}`, host: `other-${i}`, goals: [`old-${i}`], at, state: 'placed', account: null, executionPath: 'capsule', relayBody: true, hostClass: 'local' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: goal }, batches }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
  const loaded = loadFleetConductorPolicy();
  const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0, relayMissionsMax: 20, forcedCapsule: false, missionRelay: true } };
  let launches = 0;
  const unexpected = () => { throw new Error('Unexpected placement port'); };
  const ports = {
    boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
    readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
    prView: () => null, hosts: () => both ? ['rented', 'own'] : ['worker'], preemptible: (h: string) => h === 'rented',
    relaySeats: () => ({ policy: split || both ? { ...relay, order: ['sim', 'other'], backends: { sim: { ...backend, maxSessions: 5 }, other: { ...backend, id: 'other' } } } : relay, errors: [] }),
    ...(split ? { missionBrain: () => ({ door: 'relay' as const, agent: 'sim', route: 'fixture', payer: 'sim', model: null, account: null, pace: null, why: 'fixture', relayUrl: 'http://relay.invalid' }) } : {}),
    missionAvailable: (h: string) => missionDoorFor({ nativeLogin: native || h === 'own', relayCli: true, relayEnabled: true, relayUrl: 'http://relay.invalid' }),
    prepareRelayMission: () => ({ ok: true, url: 'http://relay.invalid' }),
    accountPin: () => ({ account: null, why: 'fixture' }),
    launch: () => { launches++; return { ok: true, detail: 'started' }; },
    launchMission: () => { launches++; return { ok: true, id: 'fixture-mission' }; },
    readMission: () => ({ status: 'running', id: 'fixture-mission' }),
  } as unknown as ConductorPorts;
  const d = { dir, now: new Date(at), policy, ports, runId: 'sim' };
  const tick = () => { const result = nodePlace(d); return { result, goal: readLedger(d).goals.CELL!, launches }; };
  return { d, tick };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-RELAY-SEATS-BEFORE-PLACE',
  title: 'Relay bodies wait for available seats',
  async run(ctx) {
    const oldState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
    const full = scene(join(ctx.universeRoot, 'full'), false, 3);
    const first = full.tick();
    const again = full.tick();
    const ledger = readLedger(full.d);
    ledger.batches.c0!.state = 'harvested';
    writeFileSync(join(full.d.dir, 'ledger.json'), JSON.stringify(ledger));
    const released = full.tick();
    const split = scene(join(ctx.universeRoot, 'split'), false, 0, true);
    const splitFull = split.tick();
    const splitAgain = split.tick();
    const splitLedger = readLedger(split.d);
    splitLedger.batches.m0!.state = 'harvested';
    writeFileSync(join(split.d.dir, 'ledger.json'), JSON.stringify(splitLedger));
    const splitReleased = split.tick();
    const splitAfter = split.tick();
    const splitBatch = readLedger(split.d).batches[splitReleased.goal.batch ?? ''];
    const direct = scene(join(ctx.universeRoot, 'direct'), true, 3).tick();
    const noCapsules = scene(join(ctx.universeRoot, 'no-capsules'), false, 0).tick();
    // 12-24 00:15: the fleet's ledger had room, bodies started by hand held the other seats, and the relay turned work away.
    const said = (name: string, refused: number[], agoMin: number, native = false, both = false, raw?: string) => {
      const root = join(ctx.universeRoot, name), w = scene(root, native, 0, false, both);
      mkdirSync(join(root, 'brain-relay'), { recursive: true });
      if (raw === 'unreadable') mkdirSync(join(root, 'brain-relay', 'capacity.json'));
      else writeFileSync(join(root, 'brain-relay', 'capacity.json'), raw ?? JSON.stringify(refused.map((n, i) => ({ at: Date.parse(at) - (agoMin + refused.length - 1 - i) * 60_000,
        backends: [{ backend: 'sim', payer: 'sim', inUse: 8, max: 8, coolingDownSec: 0, active: true, refusedSaturated: n, paceFactor: 1 }] }))));
      const t = w.tick();
      return { ...t, host: readLedger(w.d).batches[t.goal.batch ?? '']?.host };
    };
    const away = said('away', [107, 92], 0), once = said('once', [0, 92], 0), old = said('old', [107, 92], 30), ownLogin = said('own-login', [107, 92], 0, true), choice = said('choice', [107, 92], 0, false, true), calm = said('calm', [0, 0], 0, false, true),
      unreadable = said('unreadable', [], 0, false, false, 'unreadable'), oddRow = said('odd-row', [], 0, false, false, '[{"at":1},{}]'), longWindow = said('long-window', [0, 0, 0, 40, 60], 0);
    const checks = {
      turnedAwayWaits: away.launches === 0 && away.goal.status === 'verified',
      oneMinuteIsNotFull: once.launches === 1,
      oldNewsIsNoNews: old.launches === 1,
      ownLoginGoesOn: ownLogin.launches === 1,
      unreadableStopsNobody: unreadable.launches === 1 && oddRow.launches === 1,
      lastTwoDecide: longWindow.launches === 0,
      ownLoginFirst: choice.host === 'own',
      calmAsBefore: calm.host === 'rented',
      selectedBackendFull: splitFull.launches === 0 && splitFull.goal.status === 'verified' && splitAgain.launches === 0,
      selectedBackendReleased: splitReleased.launches === 1 && splitReleased.goal.status === 'placed' && splitAfter.launches === 1 && splitBatch?.relayBackend === 'sim',
      full: first.launches === 0 && first.goal.status === 'verified' && first.goal.brainWait?.why === 'relay seats 8/8',
      repeated: again.launches === 0,
      released: released.launches === 1 && released.goal.status === 'placed',
      direct: direct.launches === 1 && direct.goal.status === 'placed',
      capsulesMatter: noCapsules.launches === 1,
    };
    ctx.recorder.event('relay-seats', { checks, first, again, released, direct, noCapsules, away, choice, calm });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, diff: `Relay seat checks failed: ${failed.join(', ')}` } : { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    }
  },
}];
