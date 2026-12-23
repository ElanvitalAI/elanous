import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { proofRequestPath, type SpotProofRequest } from '../../../kit/fleet-conductor/spot-proof.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import type { HostFact, HostRole } from '../../../kit/resource-facts/types.js';
import { nodeFacts, readHandProof, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-PROOF-EACH-IMAGE',
  title: 'Even with an impl spot on another image, a spot of a new image gets one goal and earns impl role after PR',
  async run(ctx) {
    const dir = ctx.universeRoot;
    mkdirSync(dir, { recursive: true });
    let batchOutput: string | null = null;
    const hands = (): string[] => Object.keys(w.registry).filter(h => (w.registry[h]!.roles as string[]).includes('hand'));
    const w = spotWorld(dir, {
      conductorDir: dir,
      launchHosts: hands,
      readBatch: () => batchOutput,
      relayRoom: async () => ({ slots: 1 }),
      lease: async () => ({ ok: true, detail: 'leased' }),
      stageSlots: () => ({ stages: { impl: { queueDepth: 0 } } }),
    });
    try {
      const policy = w.deps().policy;
      const offerA = policy.offers.find(o => o.provider === 'aws')!;
      const offerB = policy.offers.find(o => o.imageFamily !== offerA.imageFamily)!;
      const spotA = 'spot-img-a';
      const spotB = 'spot-img-b';
      const at = w.now.toISOString();

      // Spot A (image A) already has proof and impl (hand) role.
      const proofDir = join(w.root, 'spot-workers', policy.onboard.hand!.proofDir);
      mkdirSync(proofDir, { recursive: true });
      writeFileSync(
        join(proofDir, `${offerA.imageFamily.replace(/[^A-Za-z0-9._-]/g, '-')}.json`),
        JSON.stringify({
          at, host: spotA, offerId: offerA.id, imageFamily: offerA.imageFamily,
          envelopes: [{ id: 'OLD-PROOF', state: 'done', pr: 11, head: 'bbbbbbbbbbbb' }],
        }),
      );
      w.registry[spotA] = { roles: ['hand'], health: 'ready' };
      w.registry[spotB] = { roles: ['gate', 'test'], health: 'ready' };
      saveFleet(w.deps(), {
        preemptions: [],
        lastLaunchAt: null,
        workers: [
          {
            host: spotA, offerId: offerA.id, provider: offerA.provider, market: offerA.market,
            region: offerA.region, zone: offerA.zone, type: offerA.type, imageFamily: offerA.imageFamily,
            instanceId: 'i-a', publicIp: '10.0.0.1', tailnetIp: '100.64.0.1', hourlyUsd: 0.2,
            state: 'ready', launchedAt: at, stateAt: at, roles: ['hand'],
          },
          {
            host: spotB, offerId: offerB.id, provider: offerB.provider, market: offerB.market,
            region: offerB.region, zone: offerB.zone, type: offerB.type, imageFamily: offerB.imageFamily,
            instanceId: 'i-b', publicIp: '10.0.0.2', tailnetIp: '100.64.0.2', hourlyUsd: 0.2,
            state: 'ready', launchedAt: at, stateAt: at, roles: ['gate', 'test'],
          },
        ],
      });

      const goal: GoalRow = {
        id: 'PROOF-NEW-IMG', version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0',
        title: 'Prove new image', done: 'Proof goal', route: 'goal', why: '', status: 'verified',
        attempts: 0, at, triedHosts: [], goal: 'Prove new image',
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {}, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

      await nodeFacts(w.deps());
      let req: SpotProofRequest | null = null;
      try { req = JSON.parse(readFileSync(proofRequestPath(dir), 'utf8')) as SpotProofRequest; } catch { req = null; }
      ctx.recorder.event('spot.proof.request', { host: req?.host, expires: req?.expires });
      if (!req || req.host !== spotB) {
        return simWorldFailure(`expected proof request for new-image spot ${spotB} even when ${spotA} has hand, got ${JSON.stringify(req)}`);
      }

      // Advance past maxFactAgeMin (25 min) while still within placeCountMaxAgeMin (75 min).
      w.tick(policy.launchWhen.maxFactAgeMin + 1);
      const nowMs = +w.now;
      const nowIso = w.now.toISOString();
      const readiness = {
        verdict: 'ready' as const, at: nowIso, failed: [], repoLagH: 0,
        passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror',
          'gh', 'gh_auth', 'mission_launch', 'impl_role', 'worker_identity', 'root_disk',
          'root_scratch', 'repo_fresh', 'relay_status', 'pty_spawn'],
      };
      const makeFact = (host: string, roles: readonly HostRole[]): HostFact => ({
        host, roles, paid: true, paidApproved: true, preemptible: true, hq: false, health: 'healthy',
        priority: 0, ncpu: 16, load1: 0, loadAt: nowIso, memAvailGb: 60, diskFreeMb: 65536,
        note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null),
      });
      // Spot A is full/unavailable so only Spot B can prove its image.
      const facts = [makeFact(spotB, ['gate', 'test'])];
      const inputs = { facts, evidence: facts, slots: null };
      const launched: Array<{ host: string; goals: string[] }> = [];
      const ports: Partial<ConductorPorts> = {
        hosts: (_purpose, request) => request
          ? gatePlacement(nowMs, { event() {} }, dir, inputs)({
              ...request, purpose: 'ta-launch', kind: 'fleet-batch',
              action: request.body === 'codex-mission' ? 'mission' : 'fleet-goal',
              body: request.body ?? 'child-harness',
            })
          : [],
        resourceRoom: (host, inflight, body, bodies, checksTypes, proof) =>
          fleetResourceRoom(host, inflight, body, nowMs, dir, inputs, { event() {} }, bodies, checksTypes, proof),
        preemptible: () => true,
        proofAllowed: () => true,
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: (host, _batch, rows) => {
          launched.push({ host, goals: rows.map(r => r.id) });
          return { ok: true, detail: 'synthetic launch' };
        },
        readBatch: (host: string) => host === spotB ? batchOutput : null,
        prView: (pr: number) => pr === 42 ? { state: 'OPEN', isDraft: false, head: 'a'.repeat(40), labels: [] } : null,
      };
      const cDeps: ConductorDeps = {
        dir, ports: ports as ConductorPorts, policy: loadFleetConductorPolicy(), now: w.now, runId: 'proof-place',
      };
      const placeOut = nodePlace(cDeps);
      ctx.recorder.event('spot.proof.place', { outcome: placeOut.outcome, launched });
      if (launched.length !== 1 || launched[0]!.host !== spotB || launched[0]!.goals.length !== 1 || launched[0]!.goals[0] !== goal.id) {
        return simWorldFailure(`expected ${spotB} to receive 1 proof goal, got ${JSON.stringify(launched)} (outcome=${placeOut.outcome})`);
      }

      // PR arrives from the capsule -> harvest -> nodeFacts grants hand (impl) role to Spot B.
      batchOutput = JSON.stringify({
        plan: { slots: { slots: 1 } },
        envelopes: [{ id: goal.id, state: 'done', summary: `CHILD_RESULT ${goal.id} pr=42 head=aaaaaaaaaaaa` }],
      });
      const harvested = nodeHarvest(cDeps);
      if (!Array.isArray(harvested.queued) || !harvested.queued.includes(42)) {
        return simWorldFailure('expected proof PR 42 to be queued by nodeHarvest', JSON.stringify(harvested));
      }
      await nodeFacts(w.deps());
      const proof = readHandProof(w.deps(), offerB.imageFamily);
      const spotBHasHand = hands().includes(spotB);
      ctx.recorder.event('spot.proof.granted', { spotBHasHand, proofPr: proof?.envelopes[0]?.pr });
      if (!spotBHasHand || proof?.envelopes[0]?.pr !== 42) {
        return simWorldFailure('expected spotB to earn hand role and image proof after PR', JSON.stringify({ spotBHasHand, proof }));
      }
      return { ok: true };
    } finally {
      w.restoreEnv();
    }
  },
}];
