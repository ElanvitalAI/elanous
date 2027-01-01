// SCENE-WRITE-FACTS-VM-ACTOR-LOAD-SHADOW — Spot vm and host actors keep the freshest heartbeat load for liveLaneHosts, spot room, and placement
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCapacityPolicy } from '../../../kit/resource-facts/capacity.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { liveHostSpreadPolicy } from '../../../kit/resource-facts/host-spread.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { hostRoom } from '../../../kit/stage-slots/index.js';
import { liveLaneHosts } from '../../../kit/stage-slots/live.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetRoomViewMemory } from '../../../resource-ledger/room-view.js';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events.js';
import { wholeThenBrokenOffThenWhole } from '../clean-second-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SPOT_HOST = 'spot-shadow-1';
const OTHER_HOST = 'spot-shadow-2';
const HEARTBEAT_LOAD = 0.5;
const STALE_VM_LOAD = 30;
const OTHER_LOAD = 1.2;
// The live look says the opposite of the ledger, so an order taken from it would be the other way round.
const PROBE_LOAD: Readonly<Record<string, number>> = { [SPOT_HOST]: 1.4, [OTHER_HOST]: 0.1 };
const SPOT_NCPU = 2;
const SPOT_ROOM_EXPECTED = 1;

function makeActorEvent(opts: {
  kind: 'vm' | 'host';
  host: string;
  at: string;
  factsAt: string;
  load1: number | null;
  loadAt?: string;
  minDisk: number;
  roles?: readonly string[];
}): WorldActorEvent {
  return {
    event: 'world-actor',
    at: opts.at,
    by: opts.kind === 'host' ? 'loop:guardian/lease' : 'loop:res/onboard',
    actor: {
      id: `${opts.kind}:${opts.host}`,
      kind: opts.kind,
      mode: 'owner',
      host: opts.host,
      registered: true,
      meta: {
        health: 'healthy',
        registryState: 'active',
        registryHealth: 'ready',
        roles: opts.roles ?? ['gate', 'test', 'hand'],
        preemptible: true,
        paid: true,
        paidApproved: true,
        ncpu: SPOT_NCPU,
        memAvailGb: 32,
        diskFreeMb: opts.minDisk,
        factsAt: opts.factsAt,
        load1: opts.load1,
        ...(opts.loadAt ? { loadAt: opts.loadAt } : {}),
        readiness: {
          at: opts.factsAt,
          verdict: 'ready',
          passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn'],
          failed: [],
        },
      },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FACTS-VM-ACTOR-LOAD-SHADOW',
    title: 'Spot vm and host actors keep the freshest heartbeat load for liveLaneHosts, spot room, and placement',
    run: context => wholeThenBrokenOffThenWhole(context, 'u1-c1-spot-room-placement', async ctx => {
      const stateDir = join(ctx.universeRoot, 'state');
      const policyFile = join(ctx.universeRoot, 'policy.json');
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(policyFile, JSON.stringify({ hosts: {} }));

      const saved = {
        ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
        ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE,
        RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER,
        RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY,
      };

      const now = new Date();
      const freshAt = new Date(now.getTime() - 1_000).toISOString();
      const oldAt = new Date(now.getTime() - 60_000).toISOString();
      const afterAt = new Date(now.getTime() - 500).toISOString();
      const minDisk = liveHostSpreadPolicy().minDiskFreeMb;
      const capacity = { ...loadCapacityPolicy(), localBonusCores: 0 };

      try {
        process.env.ELANOUS_STATE_DIR = stateDir;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        process.env.RESOURCE_FACTS_POLICY = policyFile;

        // U1 & C1: vm:<h> old load1 + host:<h> fresh heartbeat load -> liveLaneHosts load, spot room 1, and placement match heartbeat load.
        const ledgerU1 = join(ctx.universeRoot, 'ledger-u1.jsonl');
        process.env.RESOURCE_FACTS_LEDGER = ledgerU1;
        resetRoomViewMemory();
        resetResourceFactsCache();

        recordWorldEvents([
          makeActorEvent({ kind: 'host', host: SPOT_HOST, at: freshAt, factsAt: freshAt, load1: HEARTBEAT_LOAD, loadAt: freshAt, minDisk }),
          makeActorEvent({ kind: 'vm', host: SPOT_HOST, at: afterAt, factsAt: afterAt, load1: STALE_VM_LOAD, loadAt: oldAt, minDisk }),
          makeActorEvent({ kind: 'host', host: OTHER_HOST, at: freshAt, factsAt: freshAt, load1: OTHER_LOAD, loadAt: freshAt, minDisk }),
        ], ledgerU1);

        const factsU1 = resourceFacts({ ledgerPath: ledgerU1, policyFile, now, fresh: true });
        const laneU1 = liveLaneHosts('pregate', now.getTime(), 15, ledgerU1);
        const spotLaneU1 = laneU1.find(h => h.host === SPOT_HOST);
        assert.ok(spotLaneU1, 'spot host must appear in liveLaneHosts');
        assert.equal(spotLaneU1.load1, HEARTBEAT_LOAD, 'liveLaneHosts load1 must match freshest host heartbeat load');

        const rowsU1 = [...laneU1, ...factsU1.hosts].filter(h => h.host === SPOT_HOST);
        assert.ok(rowsU1.length >= 2, 'the lane and the facts must both show the spot host');
        for (const row of rowsU1) assert.equal(row.load1, HEARTBEAT_LOAD, 'every row of the spot host must carry the heartbeat load, whichever actor wrote it');

        const roomU1 = hostRoom(spotLaneU1, { slotsPerHost: null, headroom: 0.75, roomBasis: 'capacity', overloadLine: 1.0 });
        assert.equal(roomU1, SPOT_ROOM_EXPECTED, 'spot room 1 must be preserved with freshest heartbeat load');

        const orderU1 = hostsFor('tsc', {
          facts: factsU1,
          capacity,
          nowMs: now.getTime(),
          probe: host => ({ host, reachable: true, load1: PROBE_LOAD[host] ?? null, ncpu: SPOT_NCPU, diskFreeMb: minDisk }),
        });
        assert.deepEqual(orderU1, [SPOT_HOST, OTHER_HOST], 'placement must prefer spot-shadow-1 with heartbeat load 0.5 over spot-shadow-2 (1.2)');
        ctx.recorder.event('u1-c1-spot-room-placement', { load1: spotLaneU1.load1, room: roomU1, order: orderU1 });

        // E1a: 32 vm: rows with load1=null arriving after host:<h> fresh heartbeat load must not overwrite host:<h> load.
        const ledgerE1Null = join(ctx.universeRoot, 'ledger-e1-null.jsonl');
        process.env.RESOURCE_FACTS_LEDGER = ledgerE1Null;
        resetRoomViewMemory();
        resetResourceFactsCache();

        const nullVmRows: WorldActorEvent[] = [
          makeActorEvent({ kind: 'host', host: SPOT_HOST, at: freshAt, factsAt: oldAt, load1: HEARTBEAT_LOAD, loadAt: freshAt, minDisk }),
          ...Array.from({ length: 31 }, (_, i) =>
            makeActorEvent({ kind: 'vm', host: `spot-pad-${String(i + 1).padStart(2, '0')}`, at: afterAt, factsAt: afterAt, load1: null, minDisk, roles: ['hand'] }),
          ),
          makeActorEvent({ kind: 'vm', host: SPOT_HOST, at: afterAt, factsAt: afterAt, load1: null, minDisk }),
        ];
        recordWorldEvents(nullVmRows, ledgerE1Null);

        const factsE1Null = resourceFacts({ ledgerPath: ledgerE1Null, policyFile, now, fresh: true });
        const rowE1Null = factsE1Null.hosts.find(f => f.host === SPOT_HOST);
        assert.equal(rowE1Null?.load1, HEARTBEAT_LOAD, '32 vm rows with load1=null must not overwrite host:<h> heartbeat load');
        assert.equal(rowE1Null?.loadAt, freshAt, 'loadAt must remain host:<h> heartbeat loadAt');
        const laneE1Null = liveLaneHosts('pregate', now.getTime(), 15, ledgerE1Null).find(h => h.host === SPOT_HOST);
        assert.equal(laneE1Null?.load1, HEARTBEAT_LOAD, 'liveLaneHosts load1 must survive 32 vm rows with load1=null');
        ctx.recorder.event('e1-32-null-vm-rows', { load1: laneE1Null?.load1, vmCount: 32 });

        // E1b: older-loadAt vm:<h> arriving as the last actor meta must not overwrite host:<h> heartbeat load.
        const ledgerE1Old = join(ctx.universeRoot, 'ledger-e1-old.jsonl');
        process.env.RESOURCE_FACTS_LEDGER = ledgerE1Old;
        resetRoomViewMemory();
        resetResourceFactsCache();

        recordWorldEvents([
          makeActorEvent({ kind: 'host', host: SPOT_HOST, at: freshAt, factsAt: oldAt, load1: HEARTBEAT_LOAD, loadAt: freshAt, minDisk }),
          makeActorEvent({ kind: 'vm', host: SPOT_HOST, at: afterAt, factsAt: afterAt, load1: STALE_VM_LOAD, loadAt: oldAt, minDisk }),
        ], ledgerE1Old);

        const factsE1Old = resourceFacts({ ledgerPath: ledgerE1Old, policyFile, now, fresh: true });
        const rowE1Old = factsE1Old.hosts.find(f => f.host === SPOT_HOST);
        assert.equal(rowE1Old?.load1, HEARTBEAT_LOAD, 'older-loadAt vm:<h> arriving last must not overwrite host:<h> heartbeat load');
        assert.equal(rowE1Old?.loadAt, freshAt, 'loadAt must stay pinned to newer host:<h> heartbeat');
        const laneE1Old = liveLaneHosts('pregate', now.getTime(), 15, ledgerE1Old).find(h => h.host === SPOT_HOST);
        assert.equal(laneE1Old?.load1, HEARTBEAT_LOAD, 'liveLaneHosts load1 must stay pinned to newer host:<h> heartbeat');
        ctx.recorder.event('e1-older-vm-last', { load1: laneE1Old?.load1, loadAt: rowE1Old?.loadAt });

        // Two loads of the same moment: the higher one counts, whichever row has it and whichever was written first.
        for (const [name, kinds, busy] of [['host-first', ['host', 'vm'], 'vm'], ['vm-first', ['vm', 'host'], 'vm'],
          ['host-first-host-busy', ['host', 'vm'], 'host'], ['vm-first-host-busy', ['vm', 'host'], 'host']] as const) {
          const ledger = join(ctx.universeRoot, `ledger-equal-${name}.jsonl`);
          process.env.RESOURCE_FACTS_LEDGER = ledger;
          resetRoomViewMemory();
          resetResourceFactsCache();
          recordWorldEvents(kinds.map(kind => makeActorEvent({ kind, host: SPOT_HOST, at: freshAt, factsAt: freshAt,
            load1: kind === busy ? STALE_VM_LOAD : HEARTBEAT_LOAD, loadAt: freshAt, minDisk })), ledger);
          const lane = liveLaneHosts('pregate', now.getTime(), 15, ledger).find(h => h.host === SPOT_HOST);
          assert.equal(lane?.load1, STALE_VM_LOAD, `${name}: of two loads of the same moment the higher one must count`);
          assert.equal(hostRoom(lane!, { slotsPerHost: null, headroom: 0.75, roomBasis: 'capacity', overloadLine: 1.0 }), 0, `${name}: a busy server has no room`);
          // The next heartbeat is newer than both and brings the room back.
          recordWorldEvents([makeActorEvent({ kind: 'host', host: SPOT_HOST, at: afterAt, factsAt: afterAt, load1: HEARTBEAT_LOAD, loadAt: afterAt, minDisk })], ledger);
          resetRoomViewMemory();
          resetResourceFactsCache();
          const next = liveLaneHosts('pregate', now.getTime(), 15, ledger).find(h => h.host === SPOT_HOST);
          assert.equal(next?.load1, HEARTBEAT_LOAD, `${name}: a newer heartbeat must replace the load`);
          assert.equal(hostRoom(next!, { slotsPerHost: null, headroom: 0.75, roomBasis: 'capacity', overloadLine: 1.0 }), SPOT_ROOM_EXPECTED, `${name}: the room must come back with the newer heartbeat`);
        }

        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
        return { ok: true };
      } catch (err) {
        return simWorldFailure('FACTS-VM-ACTOR-LOAD-SHADOW check failed', err instanceof Error ? err.message : String(err));
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        resetRoomViewMemory();
        resetResourceFactsCache();
      }
    }),
  },
];
