import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { calm, SCENES } from '../../../kit/res-organs/world-scenes.js';
import type { HostView } from '../../../kit/res-organs/world-rows.js';
import { leasesPath, resRoot } from '../../../res-graphs/burst.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import { readVaccineEvents } from '../../../kit/immune/vaccine.js';
import { recordMemory, reinforce, convergeEvents } from '../../../kit/immune/memory-ledger.js';

const monkey = loadChaosCatalog().monkeys.find(m => m.id === 'gorilla.host-down-mid-batch')!;
const vaccine = readVaccineEvents().find(e => e.signature.antigen === monkey.antigen)!;
const world = SCENES.find(s => s.id === monkey.inject.scene)!.inject(calm());
const hosts = world.hosts as readonly HostView[];
const down = hosts.find(h => h.health === 'ready' && h.leaseState === 'stopped')!;
const spare = hosts.find(h => !h.hq && h.health === 'ready' && h.host !== down.host)!;
const immune = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/immune.yaml'), 'utf8'));

test('gorilla mid-batch → one replacement, memory demotion, storm guard and OP handoff', () => {
  expect(monkey.antigen).toBe('host.dead-but-ready');
  for (const mode of ['auto', 'cold', 'demoted', 'storm', 'failed', 'stale']) {
    const root = mkdtempSync(join(tmpdir(), 'host-loss-'));
    try {
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      mkdirSync(resRoot(root), { recursive: true });
      const now = new Date(world.nowMs);
      const ago = (minutes: number) => new Date(+now - minutes * 60_000).toISOString();
      const at = ago(3);
      const loaded = loadFleetConductorPolicy(undefined, root);
      const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
      const id = 'G1';
      const attempts = 1; // 출처: 내부 문서 `WORKER-CONTRACT` · one running mission before host loss
      const goal = { id, status: 'placed', batch: 'old', host: down.host, version: '0.4.24', kind: 'implement',
        world: 'ops', priority: 'P0', title: id, done: 'done', route: 'goal', why: 'sim', attempts, at, goal: id, triedHosts: [] };
      const old = { id: 'old', host: down.host, goals: [id], state: 'placed', executionPath: 'mission', at, missionId: 'original' };
      const batches: Record<string, unknown> = { old };
      if (mode === 'storm') for (let i = 0; i < immune.storm.same_target_same_action_max; i++) {
        batches[i] = { ...old, id: String(i), state: 'lost', lostAt: ago(1), replacementAttempted: true };
      }
      writeFileSync(leasesPath(resRoot(root)), JSON.stringify([{ host: down.host, state: down.leaseState,
        requestedAt: ago(7), startedAt: ago(6), stoppedAt: ago(mode === 'stale' ? 4 : 1) }]));
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
      if (mode !== 'cold') {
        const seed = convergeEvents([{ ...vaccine, at: ago(5) }], [])[0]!;
        recordMemory(seed, root);
        if (mode === 'demoted') for (const eventId of ['fp1', 'fp2']) {
          recordMemory(reinforce(seed.key, { eventId, at, result: 'false-positive' }), root);
        }
      }
      let brainCalls = 0;
      const launches: string[] = [], signals: string[] = [];
      const ports = {
        hosts: () => [down.host, spare.host], preemptible: (h: string) => h === down.host,
        readMission: () => ({ unreachable: 'host down' }),
        missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: false, relayEnabled: false, relayUrl: null }),
        accountPin: () => ({ account: null, why: 'sim' }), prView: () => null,
        launchMission: (host: string) => {
          launches.push(host);
          return mode === 'failed' ? { ok: false, detail: 'offline' } : { ok: true, id: 'replacement' };
        },
        mail: (_key: string, _from: string, to: string) => { signals.push(to); return true; },
        brain: () => { brainCalls++; throw Error('unexpected LLM'); },
      } as unknown as ConductorPorts;
      const d = { verifyReplay: (sha: string) => sha === vaccine.simReplaySha, now, dir, seatState: root, runId: 'sim', policy, ports };
      for (let tick = 0; tick < policy.placement.unreachableTicks; tick++) nodeHarvest(d);
      nodeHarvest(d);
      d.now = new Date(+now + 1000);
      nodePlace(d);
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const healed = events.filter(e => e.kind === 'immune-treatment');
      if (mode === 'auto') {
        nodePlace(d);
        expect(launches).toEqual([spare.host]);
        expect(brainCalls).toBe(0);
        expect(readLedger(d).goals[id]).toMatchObject({ host: spare.host, status: 'placed', attempts, infraRequeues: 1 });
        expect(healed).toHaveLength(1);
        // the lost run is a failure with a cause and an owner, although its goal already runs elsewhere
        expect(readLedger(d).batches['old']!.outcomes).toMatchObject([{ goal: id, class: 'lost', cause: 'host-lost', owner: 'GUARDIAN', action: 'Find why the host or its batch ended; the goal is placed again' }]);
        expect(healed[0]).toMatchObject({ antigen: monkey.antigen, action: 're-place', detectedAt: now.toISOString(),
          memory: 'hit', mttrMs: 1000, source: down.host, host: spare.host });
      } else {
        expect(healed).toHaveLength(0);
        expect(launches).toEqual(mode === 'failed' ? [spare.host] : []);
        expect(signals).toEqual(mode === 'stale' ? [] : ['OP']);
        if (mode === 'storm' || mode === 'demoted') expect(events.find(e => e.kind === 'immune-handoff')?.reason)
          .toBe(mode === 'storm' ? 'repeat-limit' : 'signal-only');
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
