// GOAL-SPOT-DIRECT-BATCH-NO-HARVEST-PROOF — SPOT-DIRECT-BATCH-NO-HARVEST (0.4.21).
// S: 12-20 canary 5 — spot 57b207d0 implemented a goal with a real brain and committed bd64ffb on a local self-impl branch, but a
//    spot has no gh, so the draft PR failed · the direct `eln fleet batch` path has no conductor harvest (SPOT-SHIP-VIA-HQ), so the
//    commit stranded on a host that is taken back.
// Q: through the real batch runner, is a code goal whose capsule would run on a spot (by the `spot-` name or the resource fact
//    `preemptible`) refused BEFORE launch — locally (no spawn) and on the leased remote path (the spot is skipped before its probe,
//    the next permanent host runs it, and a spot-only census is refused) — while a permanent host and a plain (non-code) body on a
//    spot still run?
// REAL path: runFleetBatch (planFleetBatch · runOne · runRemote) · isSpotHost · spotNoHarvestLine · loadFleetBatchPolicy.
// Fakes: the fleet (spawn records the host and stops there), the remote dispatch, the host facts · seeds 1..2: the spot by name /
//   by the `preemptible` fact.
// Literal expectations · no ssh · no LLM · no shadow mode.
import { loadFleetBatchPolicy, runFleetBatch, type BatchBodyKinds, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { isSpotHost } from '../../../kit/resource-facts/spot-host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KINDS: BatchBodyKinds = { completions: ['report'], codeCompletions: [], deliverableCompletion: { memo: 'report' }, deliverables: { memo: true } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-DIRECT-BATCH-NO-HARVEST-PROOF',
  title: '직접 fleet batch 는 스팟(이름 spot- · preemptible 사실)에 코드 캡슐을 발사 전 거절 — 로컬은 spawn 0 · 원격은 스팟 건너뛰고 상시 호스트로 · 스팟뿐이면 거절 · 상시 호스트와 plain 본문은 그대로',
  async run(ctx) {
    for (const seed of [1, 2]) {
      const spot = seed === 1 ? 'spot-57b207d0' : 'gcp-p7';
      const facts = seed === 1 ? [] : [{ host: 'gcp-p7', preemptible: true }];
      const spotHost = (h: string) => isSpotHost(h, facts);
      const spawned: string[] = [];
      const fleetOn = (host: string): RunFleetBatchInput['fleet'] => ({
        async spawn(req) { spawned.push(`${host}:${req.goal}`); return { ok: false, refused: 'fake: spawn reached', selection: null }; },
        async collect() { throw new Error('never collected'); },
        async stop() { return { ok: true as const, detail: 'nothing live' }; },
      });
      const local = (hostname: string, goals: RunFleetBatchInput['goals']) => runFleetBatch({
        goals, kind: 'child-harness', host: { hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 },
        hqHost: 'hq-box', hqIdentity: 'other', byHost: {}, policy: loadFleetBatchPolicy(), fleet: fleetOn(hostname), bodyKinds: KINDS, spotHost,
      });

      // ① the 12-20 shape: a code goal on the spot itself → refused before launch, nothing spawned
      let out = await local(spot, [{ id: 'impl', goal: 'Implement the cell' }]);
      if (out.envelopes[0]?.state !== 'refused' || !out.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST') || spawned.length)
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], spawned }), 'a code goal on a spot is refused before any spawn');
      // ② a plain (non-code) body on the spot needs no PR → it still launches
      out = await local(spot, [{ id: 'memo', goal: 'Write the memo', deliverable: 'memo' }]);
      if (spawned.join() !== `${spot}:Write the memo`) return simWorldFailure(JSON.stringify({ seed, spawned, env: out.envelopes[0] }), 'a plain body on a spot still launches');
      // ③ a permanent host runs the code goal as before
      spawned.length = 0;
      await local('worker-b', [{ id: 'impl', goal: 'Implement the cell' }]);
      if (spawned.join() !== 'worker-b:Implement the cell') return simWorldFailure(JSON.stringify({ seed, spawned }), 'a permanent host still launches');

      // ④ the leased remote path: the spot (most idle) is skipped before its probe · the permanent host runs it
      const calls: string[] = [];
      const remote = (byHost: RunFleetBatchInput['byHost']) => runFleetBatch({
        goals: [{ id: 'impl', goal: 'Implement the cell' }], kind: 'child-harness', host: { hostname: 'hq-box', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 },
        hqHost: 'hq-box', hqIdentity: 'hq', byHost, policy: loadFleetBatchPolicy(), fleet: fleetOn('hq-box'), bodyKinds: KINDS, spotHost,
        sleep: async () => { throw new Error('no lease wait'); },
        remote: {
          leaseMs: 1,
          async ready(host) { calls.push(`probe:${host}`); return true; },
          async run(host, goal) {
            calls.push(`run:${host}`);
            return { state: 'finished', envelope: { id: 'impl', goal: goal.goal, lane: 'lane:impl', workerId: 'child-1', state: 'done', summary: 'completed', left: [] } };
          },
        },
      });
      out = await remote({ 'hq-box': { idle: 9, working: 0 }, [spot]: { idle: 8, working: 0 }, 'worker-b': { idle: 1, working: 0 } });
      if (calls.join() !== 'probe:worker-b,run:worker-b' || out.envelopes[0]?.state !== 'done' || !out.envelopes[0]!.summary.includes(`SPOT-DIRECT-BATCH-NO-HARVEST: ${spot}`))
        return simWorldFailure(JSON.stringify({ seed, calls, env: out.envelopes[0] }), 'the remote path skips the spot before its probe and runs on the permanent host');
      // ⑤ a census of spots only → refused, never launched
      calls.length = 0;
      out = await remote({ 'hq-box': { idle: 9, working: 0 }, [spot]: { idle: 8, working: 0 } });
      if (calls.length || out.envelopes[0]?.state !== 'refused' || !out.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST'))
        return simWorldFailure(JSON.stringify({ seed, calls, env: out.envelopes[0] }), 'a spot-only census is refused before launch');
      ctx.recorder.event(`spot-direct-batch-seed-${seed}`, { spot, refused: true });
    }
    return { ok: true };
  },
}];
