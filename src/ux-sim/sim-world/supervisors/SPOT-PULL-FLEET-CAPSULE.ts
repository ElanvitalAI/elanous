// SPOT-PULL-FLEET-CAPSULE (0.4.22 · 12-20 canary 5 follow-up).
// S: SPOT-DIRECT-BATCH-NO-HARVEST refused a code goal on a spot before launch — safe, but the work never ran: the
//    direct `eln fleet batch` path has no conductor leg, so a spot's capacity sits idle for code goals.
// Q: through the real batch runner, when a harvest door (place=envelope enqueue · mission-harvest → HQ push/PR) is
//    given, is a code goal whose capsule would run on a spot (by the `spot-` name or the resource fact
//    `preemptible`) PLACED as an envelope row — no spawn, state `placed`, the door consulted exactly once with the
//    goal and the host — while a plain (non-code) body and a permanent host still launch, a refused door keeps the
//    old refusal (naming the door's reason), and with NO door (the repair off) the refusal is the old
//    SPOT-DIRECT-BATCH-NO-HARVEST line (RED)?
// REAL path: runFleetBatch (runOne · resolveBatchGoalBody) · isSpotHost · the input.spotHarvest door.
// Fakes: the fleet (spawn records the host and stops there) · the harvest door (records its calls) · the host facts
//   · seeds 1..2: the spot by name / by the `preemptible` fact.
// Literal expectations · no ssh · no LLM · no shadow mode.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetBatchPolicy, runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { isSpotHost } from '../../../kit/resource-facts/spot-host.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { loadMissionHarvestPolicy, readMissionInbox, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KINDS: RunFleetBatchInput['bodyKinds'] = { completions: ['report'], codeCompletions: [], deliverableCompletion: { memo: 'report' }, deliverables: { memo: true } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-PULL-FLEET-CAPSULE',
  title: '스팟의 코드 캡슐은 봉투로 place — 문이 있으면 place=envelope (spawn 0 · 문 1회), 문이 거절·없으면(수리 끔) 옛 거절 RED · plain 본문과 상시 호스트는 그대로',
  async run(ctx) {
    for (const seed of [1, 2]) {
      const spot = seed === 1 ? 'spot-57b207d0' : 'gcp-p7';
      // HOST-CLASS-FROM-LEDGER (#48811): a spot is the ledger's preemptible flag, never the name
      const facts = [{ host: spot, preemptible: true }];
      const spotHost = (h: string) => isSpotHost(h, facts);
      const CODE: BatchGoal = { id: 'impl', goal: 'Implement the cell' };
      const PLAIN: BatchGoal = { id: 'memo', goal: 'Write the memo', deliverable: 'memo' };
      const spawned: string[] = [];
      const doorCalls: Array<{ goal: string; host: string }> = [];
      const fleetOn = (host: string): RunFleetBatchInput['fleet'] => ({
        async spawn(req) { spawned.push(`${host}:${req.goal}`); return { ok: false, refused: 'fake: spawn reached', selection: null }; },
        async collect() { throw new Error('never collected'); },
        async stop() { return { ok: true as const, detail: 'nothing live' }; },
      });
      const local = (hostname: string, goals: readonly BatchGoal[], door?: RunFleetBatchInput['spotHarvest']) => runFleetBatch({
        goals, kind: 'child-harness', host: { hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 },
        hqHost: 'hq-box', hqIdentity: 'other', byHost: {}, policy: loadFleetBatchPolicy(), fleet: fleetOn(hostname), bodyKinds: KINDS, spotHost,
        ...(door ? { spotHarvest: door } : {}),
      });

      // ① the repair: a code goal on the spot is PLACED as an envelope row — no spawn, the door queues mission-harvest
      const dir = join(ctx.universeRoot, `spot-harvest-${seed}`);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const mp = loadMissionHarvestPolicy();
      const policy = loadFleetConductorPolicy();
      const now = new Date('2026-12-25T08:00:00Z');
      const missionId = `11111111-aaaa-4bbb-8ccc-00000000000${seed}`;
      const head = seed.toString(16).repeat(40).slice(0, 40);
      const door: RunFleetBatchInput['spotHarvest'] = (goal, host) => {
        doorCalls.push({ goal: goal.goal, host });
        const reg = registerSupervisorMission(dir, mp, {
          missionId, host: spot, cell: 'SPOT-PULL-FLEET-CAPSULE', version: '0.4.28', priority: 'P1',
          title: goal.goal, branch: `OP/spot-pull-${seed}`, checkout: `~/wt/spot-pull-${seed}`, base: mp.base, seat: 'OP', claim: false,
        }, now);
        return reg.ok ? { ok: true, line: `envelope row queued · mission-harvest ${missionId}` } : { ok: false, refused: reg.why };
      };
      let out = await local(spot, [CODE], door);
      const inbox = readMissionInbox(dir, mp, 0);
      if (spawned.length || doorCalls.length !== 1 || doorCalls[0]!.goal !== CODE.goal || !doorCalls[0]!.host.includes(spot.split('-')[0]!)
        || out.envelopes[0]?.state !== 'placed' || !out.envelopes[0]!.summary.includes('SPOT-PULL-FLEET-CAPSULE') || !out.envelopes[0]!.summary.includes('mission-harvest')
        || inbox.rows.length !== 1 || inbox.rows[0]!.missionId !== missionId)
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], spawned, doorCalls, inbox }), 'a code goal on a spot is placed as an envelope row and queued for mission-harvest');

      // ①b mission-harvest adopts the queued envelope, reads the execution receipt, and ships through HQ push/PR
      const shipped: Array<{ goal: string; head: string; pr: number }> = [];
      const ports = {
        hosts: () => [spot],
        readBatch: () => null,
        readMission: () => ({ status: 'done' as const, summary: 'spot capsule done', agent: 'codex', tried: [{ body: 'codex', class: 'completed', why: 'completed', code: 0, items: 3, output: true }] }),
        missionBranch: () => ({ ahead: 1, head }),
        mainSubjects: () => [],
        missionInMain: () => ({ landed: false as const }),
        openPrForBranch: () => null,
        shipToHq: (i: { goalId: string }) => {
          const pr = 99000 + seed;
          shipped.push({ goal: i.goalId, head, pr });
          return { ok: true as const, pr, head };
        },
        pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }),
        boardList: () => [],
        boardSet: () => true,
        mail: () => true,
      } as unknown as ConductorPorts;
      const runId = `sim-spot-pull-${seed}`;
      const deps: ConductorDeps = { now, dir, runId, policy, ports, missionHarvest: mp, pregateClock: () => 0 };
      nodeHarvest(deps);
      await nodeShipRound(deps);
      const events = (existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8') : '')
        .split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; cell?: string; pr?: number; head?: string });
      const adopted = events.filter(e => e.kind === 'mission-harvest-adopted' && e.cell === 'SPOT-PULL-FLEET-CAPSULE');
      const shipEv = events.filter(e => e.kind === 'mission-harvest-ship' && e.cell === 'SPOT-PULL-FLEET-CAPSULE');
      const goalRow = readLedger(deps).goals['SPOT-PULL-FLEET-CAPSULE'];
      if (adopted.length !== 1 || shipEv.length !== 1 || shipped.length !== 1 || shipped[0]!.pr !== 99000 + seed || goalRow?.pr !== 99000 + seed)
        return simWorldFailure(JSON.stringify({ seed, adopted, shipEv, shipped, goalRow }), 'mission-harvest must adopt execution receipt and ship through HQ push/PR');

      // ② a refused door keeps the old refusal, naming the door's reason
      doorCalls.length = 0;
      out = await local(spot, [CODE], () => ({ ok: false, refused: 'conductor off' }));
      if (spawned.length || out.envelopes[0]?.state !== 'refused' || !out.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST') || !out.envelopes[0]!.summary.includes('conductor off'))
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], spawned }), 'a refused door keeps the refusal naming the door reason');

      // ③ the repair OFF (no door): the old refusal stands — RED under the pre-repair behavior
      doorCalls.length = 0;
      out = await local(spot, [CODE]);
      if (spawned.length || out.envelopes[0]?.state !== 'refused' || !out.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST'))
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], spawned }), 'without the door the old refusal stands');

      // ④ a plain (non-code) body on the spot still launches — the door is never consulted
      doorCalls.length = 0;
      out = await local(spot, [PLAIN], door);
      if (spawned.join() !== `${spot}:Write the memo` || doorCalls.length)
        return simWorldFailure(JSON.stringify({ seed, spawned, doorCalls, env: out.envelopes[0] }), 'a plain body on a spot still launches, door untouched');

      // ⑤ a permanent host runs the code goal as before — the door is never consulted
      spawned.length = 0;
      out = await local('worker-b', [CODE], door);
      if (spawned.join() !== 'worker-b:Implement the cell' || doorCalls.length)
        return simWorldFailure(JSON.stringify({ seed, spawned, doorCalls }), 'a permanent host still launches, door untouched');

      ctx.recorder.event(`spot-pull-fleet-capsule-seed-${seed}`, { spot, runId, pr: shipped[0]?.pr, placed: true, doorCalls: doorCalls.length });
    }
    return { ok: true };
  },
}];
