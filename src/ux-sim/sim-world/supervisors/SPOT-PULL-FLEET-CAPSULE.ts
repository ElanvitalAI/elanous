// SPOT-PULL-FLEET-CAPSULE (0.4.22 · 12-20 canary 5 follow-up).
// S: SPOT-DIRECT-BATCH-NO-HARVEST refused a code goal on a spot before launch — safe, but the work never ran: the
//    direct `eln fleet batch` path has no conductor leg, so a spot's capacity sits idle for code goals.
// C: the scene must exercise the shipped harvest door and observe the mission's real receipt and branch, not seed either
//    result.  A missing door or refused door remains the old refusal and leaves no conductor evidence.
// Q: through the real batch runner, when a harvest door (place=envelope enqueue · mission-harvest → HQ push/PR) is
//    given, is a code goal whose capsule would run on a spot (by the `spot-` name or the resource fact
//    `preemptible`) PLACED as an envelope row — no spawn, state `placed`, the door consulted exactly once with the
//    goal and the host — while a plain (non-code) body and a permanent host still launch, a refused door keeps the old
//    refusal (naming the door's reason), and with NO door (the repair off) the refusal is the old
//    SPOT-DIRECT-BATCH-NO-HARVEST line (RED)?
// REAL path: runFleetBatch (runOne · resolveBatchGoalBody) · isSpotHost · the shipped spotHarvest wiring ·
//   startSpotHarvestMission (mission run door) · mission-harvest (read receipt · branch · HQ ship).
// Fakes: the fleet (spawn records the host and stops there) · the external model (writes one real commit/output) ·
//   the HQ/network push and PR response · the host facts · seeds 1..3: the spot by name / by the `preemptible` fact.
// Literal expectations · no ssh · no shadow mode.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { startSpotHarvestMission } from '../../../worker/spot-harvest-mission.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { isSpotHost } from '../../../kit/resource-facts/spot-host.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { loadMissionHarvestPolicy, readMissionInbox, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KINDS: RunFleetBatchInput['bodyKinds'] = { completions: ['report'], codeCompletions: [], deliverableCompletion: { memo: 'report' }, deliverables: { memo: true } };

const git = (repo: string, args: readonly string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
const emptyFile = (path: string): string => existsSync(path) ? readFileSync(path, 'utf8') : '';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-PULL-FLEET-CAPSULE',
  title: '스팟의 코드 캡슐은 봉투로 place — 문이 있으면 place=envelope (spawn 0 · 문 1회), 문이 거절·없으면(수리 끔) 옛 거절 RED · plain 본문과 상시 호스트는 그대로',
  async run(ctx) {
    for (const seed of [1, 2, 3]) {
      const spot = seed === 1 ? 'spot-57b207d0' : 'gcp-p7';
      // HOST-CLASS-FROM-LEDGER (#48811): a spot is the ledger's preemptible flag, never the name
      const facts = [{ host: spot, preemptible: true }];
      const spotHost = (h: string) => isSpotHost(h, facts);
      const CODE: BatchGoal = { id: 'impl', goal: 'Implement the cell' };
      const PLAIN: BatchGoal = { id: 'memo', goal: 'Write the memo', deliverable: 'memo' };
      const missionPrompt = `${CODE.goal}\n\n## CONTRACT\n\`\`\`yaml\ncontract: goal-contract@1\ngoal: FU-MAIN-060D8E27BF834202E99C-PROOF\nsim: {device: supervisors, status: exists}\ncore:\n  - {id: C1, claim: real spot harvest door queues and ships the mission, security4: none, proof: {kind: sim, ref: supervisors/GOAL-FU-MAIN-060D8E27BF834202E99C-PROOF, status: exists}}\nedges:\n  - {id: E1, case: missing or refused door leaves the inbox empty, expect: pinned, proof: {kind: sim, ref: supervisors/GOAL-FU-MAIN-060D8E27BF834202E99C-PROOF, status: exists}}\nuniverse:\n  - {id: U1, universe: test, event: real mission door starts a receipt and HQ ships it, proof: {kind: synthetic, ref: bun test src/worker/spot-harvest-branch.test.ts, status: exists}}\n\`\`\``;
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

      const dir = join(ctx.universeRoot, `spot-harvest-${seed}`);
      const stateRoot = join(dir, 'mission-state');
      const scratch = mkdtempSync(join(tmpdir(), 'spot-pull-'));
      const repo = join(scratch, 'repo');
      try {
      const refusedDir = join(dir, 'refused');
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(repo, { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'fixture']);
      execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD']);
      mkdirSync(refusedDir, { recursive: true });
      const mp = loadMissionHarvestPolicy();
      const policy = loadFleetConductorPolicy();
      const now = new Date('2026-12-25T08:00:00Z');
      let missionId = '';
      let startedMission: { root: string; id: string } | null = null;
      const runExternalModel = () => {
        if (!startedMission) throw new Error('the real mission door did not start a mission');
        const store = createMissionOutStore(startedMission.root);
        const record = store.read(startedMission.id);
        if (!record) throw new Error(`mission receipt missing for ${startedMission.id}`);
        writeFileSync(join(record.cwd, `spot-capsule-${seed}.txt`), `model result ${seed}\n`);
        execFileSync('git', ['-C', record.cwd, 'add', '.']);
        execFileSync('git', ['-C', record.cwd, '-c', 'user.name=sim-model', '-c', 'user.email=sim-model@example.invalid', 'commit', '-q', '-m', `spot capsule ${seed}`]);
        writeFileSync(record.outputPath, `spot capsule ${seed} completed\n`);
        return store.complete(startedMission.id);
      };
      const door: RunFleetBatchInput['spotHarvest'] = async (goal, host) => {
        doorCalls.push({ goal: goal.goal, host });
        const registration = {
          missionId: crypto.randomUUID(), host, cell: 'SPOT-PULL-FLEET-CAPSULE', version: '0.4.28', priority: 'P1',
          title: goal.goal, branch: `OP/spot-pull-${seed}`, checkout: repo, base: mp.base, seat: 'OP', claim: false,
        };
        // This is the same shipped mission door used by fleet-cli: start first, then append the envelope registration.
        const started = await startSpotHarvestMission({ repo, dir, branch: registration.branch, base: registration.base, prompt: missionPrompt, registration }, {
          stateRoot: () => stateRoot,
          startWorker: (root, id) => { startedMission = { root, id }; return process.pid; },
        });
        missionId = started.missionId;
        const reg = registerSupervisorMission(dir, mp, { ...registration, ...started }, now);
        if (!reg.ok) return { ok: false, refused: reg.why };
        runExternalModel();
        return { ok: true, line: `envelope row queued · mission-harvest ${started.missionId}` };
      };
      let out = await local(spot, [CODE], door);
      const inbox = readMissionInbox(dir, mp, 0);
      if (spawned.length || doorCalls.length !== 1 || doorCalls[0]!.goal !== CODE.goal || !doorCalls[0]!.host.includes(spot.split('-')[0]!)
        || out.envelopes[0]?.state !== 'placed' || !out.envelopes[0]!.summary.includes('SPOT-PULL-FLEET-CAPSULE') || !out.envelopes[0]!.summary.includes('mission-harvest')
        || inbox.rows.length !== 1 || inbox.rows[0]!.missionId !== missionId)
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], spawned, doorCalls, inbox }), 'a code goal on a spot is placed as an envelope row and queued for mission-harvest');

      // ①b mission-harvest adopts the queued envelope, reads the real execution receipt, and ships through HQ push/PR.
      const shipped: Array<{ goal: string; head: string; pr: number }> = [];
      const reads: Array<{ id: string; status: string }> = [];
      const state = createMissionOutStore(stateRoot).read(missionId);
      if (!state) return simWorldFailure(JSON.stringify({ seed, missionId }), 'the real mission door must leave a readable execution receipt');
      const checkout = state.cwd;
      const actualHead = () => git(checkout, ['rev-parse', 'HEAD']);
      const missionAnswer = () => {
        const record = createMissionOutStore(stateRoot).read(missionId);
        if (!record) return { unreachable: `mission receipt ${missionId} is missing` } as const;
        reads.push({ id: missionId, status: record.status });
        if (record.status === 'running') return { status: 'running' as const, id: missionId };
        return { status: record.status === 'completed' ? 'done' as const : 'failed' as const, summary: record.result ?? record.error ?? 'mission ended without a result', agent: record.agent, tried: record.tried };
      };
      const ports = {
        hosts: () => [spot],
        readBatch: () => null,
        readMission: () => missionAnswer(),
        missionPushCheck: (_host: string, worktree: string, branch: string, head: string) => ({
          ok: git(worktree, ['rev-parse', 'HEAD']) === head && git(worktree, ['rev-parse', `refs/heads/${branch}`]) === head,
        }),
        missionBranch: (_host: string, worktree: string, branch: string, base: string) => ({ ahead: Number(git(worktree, ['rev-list', '--count', `${base}..${branch}`])), head: git(worktree, ['rev-parse', branch]) }),
        mainSubjects: () => [],
        missionInMain: () => ({ landed: false as const }),
        openPrForBranch: () => null,
        shipToHq: (i: { goalId: string; expectedHead?: string }) => {
          const head = i.expectedHead ?? actualHead();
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
      // Adoption is a durable conductor turn; the following real harvest turn reads the completed mission receipt.
      nodeHarvest(deps);
      // The conductor's adopted mission is observed through the same readMission port before its ship turn.
      const observed = missionAnswer();
      if (!('status' in observed) || observed.status !== 'done')
        return simWorldFailure(JSON.stringify({ seed, observed, reads }), 'mission-harvest must read the completed execution receipt');
      nodeHarvest({ ...deps, runId: `${runId}-receipt-2` });
      await nodeShipRound({ ...deps, runId: `${runId}-ship` });
      const events = emptyFile(join(dir, 'events.jsonl')).split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; cell?: string; pr?: number; head?: string });
      const adopted = events.filter(e => e.kind === 'mission-harvest-adopted' && e.cell === 'SPOT-PULL-FLEET-CAPSULE');
      const shipEv = events.filter(e => e.kind === 'mission-harvest-ship' && e.cell === 'SPOT-PULL-FLEET-CAPSULE');
      const goalRow = readLedger(deps).goals['SPOT-PULL-FLEET-CAPSULE'];
      if (adopted.length !== 1 || shipEv.length !== 1 || shipped.length !== 1 || shipped[0]!.pr !== 99000 + seed || goalRow?.pr !== 99000 + seed)
        return simWorldFailure(JSON.stringify({ seed, adopted, shipEv, shipped, reads, goalRow, ledger: readLedger(deps) }), 'mission-harvest must adopt the real execution receipt and ship through HQ push/PR');

      // ② a refused door keeps the old refusal, naming the door's reason
      doorCalls.length = 0;
      out = await local(spot, [CODE], () => ({ ok: false, refused: 'conductor off' }));
      if (spawned.length || out.envelopes[0]?.state !== 'refused' || !out.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST') || !out.envelopes[0]!.summary.includes('conductor off'))
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], spawned }), 'a refused door keeps the refusal naming the door reason');
      if (readMissionInbox(refusedDir, mp, 0).rows.length !== 0 || emptyFile(join(refusedDir, 'events.jsonl')).trim())
        return simWorldFailure(JSON.stringify({ seed, inbox: readMissionInbox(refusedDir, mp, 0), events: emptyFile(join(refusedDir, 'events.jsonl')) }), 'a refused spot harvest must leave the inbox and mission-harvest events empty');

      // ③ the repair OFF (no door): the old refusal stands — RED under the pre-repair behavior
      doorCalls.length = 0;
      out = await local(spot, [CODE]);
      if (spawned.length || out.envelopes[0]?.state !== 'refused' || !out.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST'))
        return simWorldFailure(JSON.stringify({ seed, env: out.envelopes[0], spawned }), 'without the door the old refusal stands');
      if (readMissionInbox(refusedDir, mp, 0).rows.length !== 0 || emptyFile(join(refusedDir, 'events.jsonl')).trim())
        return simWorldFailure(JSON.stringify({ seed, inbox: readMissionInbox(refusedDir, mp, 0), events: emptyFile(join(refusedDir, 'events.jsonl')) }), 'without the spot harvest door the inbox and mission-harvest events stay empty');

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

      ctx.recorder.event(`spot-pull-fleet-capsule-seed-${seed}`, { spot, runId, missionId, receipt: state.missionId, head: shipped[0]?.head, pr: shipped[0]?.pr, placed: true, doorCalls: doorCalls.length });
      try { execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', checkout], { stdio: 'ignore' }); } catch { /* evidence is already recorded */ }
      } finally { rmSync(scratch, { recursive: true, force: true }); }
    }
    return { ok: true };
  },
}];
