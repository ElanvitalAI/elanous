// GUARDIAN-SPOT-DEMAND-FLEET-QUEUE — Fleet repair queue warms one spot and proves hand with one capsule (#48345).
// Synthetic events at the REAL entry points: the guardian graph walk (guardian-spot-workers) ⊕ nodeFacts over a fake cloud, and the
// fleet conductor's nodeRead / nodePlace / nodeHarvest over fake ports. With the land lane idle and 20 repair goals queued, the guardian
// must warm exactly one spot, write one proof request, the conductor must place one board goal (never a repair) on it as a capsule, and
// that capsule's PASS must promote the host to hand. Expected values are literals (no values read back as expectations).
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capacityAskOf } from '../../../kit/fleet-conductor/index.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeRead, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeFacts, readHandProof, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SCENE-AUTHOR-714AD59900785351BEB27155-PROOF',
    title: 'Fleet repair queue warms one spot and proves hand with one capsule',
    async run(ctx) {
      const policy = loadFleetConductorPolicy();
      const repair = policy.board.kinds.find(k => k.repairsPr)!;
      const row = (id: string, kind: string, at: string): GoalRow => ({
        id, kind, status: 'verified', at, priority: 'P0', world: 'supervisors', version: '0.4.23',
        title: id, done: id, why: id, goal: id, route: 'goal', attempts: 0, triedHosts: [],
      });
      const dir = join(ctx.universeRoot, 'seat', 'conductor');
      mkdirSync(dir, { recursive: true });
      let output: string | null = null;
      const hands = (): string[] => Object.keys(w.registry).filter(h => (w.registry[h]!.roles as string[]).includes('hand'));
      const w = spotWorld(dir, {
        relayRoom: async () => ({ slots: 20 }), conductorDir: dir, launchHosts: hands, lease: async () => ({ ok: true, detail: 'leased' }),
        readBatch: () => output,
        // idle land lane: no stage pressure at all — only the fleet repair queue can ask for a spot
        stageSlots: (): StageSlots => ({ stages: { land: { localRoom: 1, cap: 1, queueDepth: 0, kpi: { waitPerSlot: 0 } } } }),
      });
      try {
        w.setPressure(false);
        const at = w.now.toISOString();
        const ledger = readLedger({ dir });
        const save = () => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
        for (let i = 1; i <= 20; i++) { const g = row(repair.prefix + i, repair.kind, at); ledger.goals[g.id] = g; }
        save();
        mkdirSync(join(w.root, 'kpi-capacity'), { recursive: true });
        const ask = capacityAskOf({ deficit: 1, freeHosts: 0, waiting: 20, hostSlots: [] }, policy, w.now);
        assert.ok(ask, 'the conductor asks for capacity with 20 repairs waiting');
        writeFileSync(spotAskPath(w.root), JSON.stringify({ at, ...ask, stage: 'impl', by: 'DSP' }));

        // ① the guardian graph walk: one warm spot, no hand yet, one proof request for 20 repairs
        await w.walk('guardian-spot-workers');
        const hosts = Object.keys(w.registry);
        ctx.recorder.event('guardian-walk', { hosts, hands: hands() });
        assert.equal(hosts.length, 1, 'exactly one spot warmed for the repair queue');
        const host = hosts[0]!;
        assert.deepEqual(hands(), []);
        const requests = w.events().filter(e => e.kind === 'hand-proof-request');
        assert.equal(requests.length, 1);
        assert.equal(requests[0]!.host, host);
        assert.equal(requests[0]!.repairs, 20);
        const demand = JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8')).demand;
        const impl = (demand.plan as Array<{ stage: string; forecast: number; servable: number; workers: number }>).find(p => p.stage === 'impl');
        assert.deepEqual(impl && { forecast: impl.forecast, servable: impl.servable, workers: impl.workers }, { forecast: 20, servable: 20, workers: 1 });

        // ② the conductor: room for one proof cell; repairs never ride the unauthenticated capsule
        const launches: string[][] = [];
        // A placement query goes through the REAL gate placement over the spot world's registry (#48925); a route query lists hands.
        const placementHosts: ConductorDeps['ports']['hosts'] = (_, request) => {
          if (!request) return hands();
          const loadAt = new Date().toISOString(); // readiness freshness is judged on the wall clock
          const facts = Object.entries(w.registry).map(([h, r]) => ({
            host: h, hq: false, health: 'healthy', priority: 40, ncpu: 8, loadAt, load1: 0, memAvailGb: 64, diskFreeMb: 65536,
            note: null, source: 'ledger', readiness: { verdict: 'ready', at: loadAt, failed: [], passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity'] }, ...r, // leased by hand-lease before the request
          }));
          return gatePlacement(Date.parse(loadAt), { event(r) { ctx.recorder.event('placement', r); } }, undefined, { slots: null, facts } as unknown as Parameters<typeof gatePlacement>[3])({ ...request, purpose: 'ta-launch', kind: 'fleet-batch' });
        };
        const d: ConductorDeps = { now: w.now, dir, runId: 'scene', policy, ports: {
          hosts: placementHosts, preemptible: h => w.registry[h]?.preemptible === true, proofAllowed: h => h === host,
          boards: () => [], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => true,
          brain: async () => null, accountPin: () => ({ account: null, why: 'leased' }),
          launch: (h, _, goals) => { launches.push([h, ...goals.map(g => g.id)]); return { ok: true, detail: 'started' }; },
          readBatch: () => output, pregateStart: () => ({ ok: true, detail: '' }), pregatePoll: () => null,
          prView: () => null, prReady: () => true, mail: () => false,
        } };
        await nodeRead(d);
        assert.equal(JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).capacity.featureWant, 1);
        nodePlace(d);
        assert.deepEqual(launches, [], 'no repair goal is placed on the proof capsule');
        for (const id of ['FIRST', 'SECOND']) ledger.goals[id] = row(id, policy.board.defaultKind, at);
        save();
        assert.equal(nodePlace(d).outcome, 'placed');
        nodePlace(d);
        assert.deepEqual(launches, [[host, 'FIRST']], 'one proof capsule, one board goal');
        const batches = Object.values(readLedger(d).batches);
        assert.equal(batches.length, 1);
        assert.equal(batches[0]!.executionPath, 'capsule');

        // ③ the capsule PASSes → the guardian promotes the host to hand and records the image proof
        w.tick(1);
        await nodeFacts(w.deps());
        assert.deepEqual(hands(), []);
        output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
          { id: 'FIRST', state: 'done', summary: 'CHILD_RESULT FIRST pr=42 head=aaaaaaaaaaaa expect=green' },
        ] });
        nodeHarvest({ ...d, now: w.now });
        await nodeFacts(w.deps());
        ctx.recorder.event('hand-proof', { hands: hands(), launches });
        assert.deepEqual(hands(), [host]);
        const family = w.deps().policy.offers.find(o => o.id === w.fleet().workers[0]!.offerId)!.imageFamily;
        assert.deepEqual(readHandProof(w.deps(), family)?.envelopes, [{ id: 'FIRST', state: 'done', pr: 42 }]);
        await nodeFacts(w.deps());
        assert.equal(w.events().filter(e => e.kind === 'hand-proof-request').length, 1, 'the request is single-use');
        assert.equal(nodePlace({ ...d, now: w.now }).outcome, 'placed');
        assert.deepEqual(launches.at(-1), [host, 'SECOND']);
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2 });
        return { ok: true };
      } finally { w.restoreEnv(); }
    },
  },
];
