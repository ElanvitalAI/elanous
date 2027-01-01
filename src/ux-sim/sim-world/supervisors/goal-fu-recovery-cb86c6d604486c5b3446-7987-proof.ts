// GOAL-FU-RECOVERY-CB86C6D604486C5B3446-7987-PROOF — Keep completed work and arrange missing proof scene on missing-proof-evidence triage
// Drives real fleet-conductor nodes (harvest, autopsy, cards, place), real checkpoint store/prune/resume over git repos,
// and real RUN-DOCTOR + goal-queue triage against fake hosts/bodies in ctx.universeRoot.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeCards, nodeCheckpoint, nodeHarvest, nodePlace, readCheckpointState, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { loadSpotCheckpointPolicy, snapshotCheckpoint, spotCheckpointPolicyPath, type CheckpointGit } from '../../../worker/spot-checkpoint.js';
import { makeWorld } from '../fleet/spot-work-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL = 'CELL-CB86-PROOF';
const HOSTS = ['worker-a', 'worker-b'] as const;
const WHO = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
const git = (cwd: string, args: readonly string[], env: Record<string, string> = {}) =>
  execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...WHO, ...env } }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-CB86C6D604486C5B3446-7987-PROOF',
    title: 'Keep completed work and arrange missing proof scene on missing-proof-evidence triage',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'recover');
      mkdirSync(root, { recursive: true });
      const world = makeWorld(root);
      const policy = loadFleetConductorPolicy();
      const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
      const ckPolicy = { ...shipped, hq: { ...shipped.hq, resumeWaitMin: 0 } };
      const dir = agentHome(root, 'fleet-conductor');
      const storeAbs = join(root, 'store');
      mkdirSync(dir, { recursive: true });

      const repos: Record<string, string> = { 'worker-a': world.spot, 'worker-b': world.next };
      // Commit completed product work on worker-a and snapshot it as a checkpoint ref.
      const baseSha = git(world.spot, ['rev-parse', 'HEAD']);
      writeFileSync(join(world.spot, 'completed-work.ts'), 'export const done = true;\n');
      git(world.spot, ['add', 'completed-work.ts']);
      git(world.spot, ['commit', '-m', 'feat: completed product work']);
      const ckGit: CheckpointGit = (args, env = {}) => git(world.spot, [...args], env);
      const snap = snapshotCheckpoint({ goalId: GOAL, baseSha, reason: 'gave up', refPrefix: ckPolicy.capsule.refPrefix, git: ckGit, tmpIndex: join(root, 'ckpt-index'), force: true });
      assert.ok(snap.head, snap.line);
      const completedHead = snap.head;

      const baseTime = Date.parse('2026-12-28T18:52:00Z');
      const iso = (min: number) => new Date(baseTime + min * 60_000).toISOString();
      const missingSummary = `Error: agent exited with code 1: gave up with work left: C1: scene supervisors/${GOAL} is missing`;

      const initialGoal: GoalRow = {
        id: GOAL,
        version: '0.4.29',
        kind: 'cell',
        world: 'supervisors',
        priority: 'P0',
        title: GOAL,
        done: `eln sim run supervisors/${GOAL}`,
        route: 'goal',
        why: 'placed',
        goal: `Implement ${GOAL} and write supervisors/${GOAL}`,
        at: iso(-90),
        progressAt: iso(-60),
        attempts: 1,
        triedHosts: [],
        batch: 'b1',
        host: 'worker-a',
        status: 'placed',
        cuts: [
          { cut: 'gave up', host: 'worker-a', head: completedHead, brain: 'b0' },
          { cut: 'gave up', host: 'worker-a', head: completedHead, brain: 'b1' },
        ],
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        goals: { [GOAL]: initialGoal },
        batches: {
          b1: { id: 'b1', host: 'worker-a', at: iso(-70), state: 'placed', executionPath: 'capsule', ship: true, goals: [GOAL] },
        },
        pregates: {},
      }));

      let out: ReturnType<ConductorPorts['readBatch']> = JSON.stringify({ slots: 1, envelopes: [{ id: GOAL, state: 'blocked', summary: missingSummary }] });
      let currentHost: string = 'worker-a';
      const launched: { host: string; goals: BatchGoalRow[] }[] = [];
      const never = () => { throw new Error('unexpected port'); };
      const ports: ConductorPorts = {
        boards: () => ['0.4.29'],
        throughput: never,
        boardList: () => [],
        boardSet: never,
        brain: never,
        pregateStart: never,
        pregatePoll: never,
        prReady: never,
        hosts: () => [...HOSTS],
        accountPin: () => ({ account: null, why: 'sim' }),
        githubLogin: () => true,
        launch: (host, _b, goals) => {
          launched.push({ host, goals: [...goals] });
          currentHost = host;
          return { ok: true, detail: `b-${launched.length}` };
        },
        readBatch: () => out,
        mail: () => true,
        prView: () => ({ state: 'OPEN', isDraft: false, head: 'b'.repeat(40) }),
        goingAway: () => false,
        fetchCheckpoints: host => liveFetchCheckpoints(host, { policy: ckPolicy, storeAbs, objectsFromAbs: world.hq, remoteRepo: repos[host]!, url: h => repos[h]! }),
        seedResume: (host, ck) => liveSeedResume(host, ck, { policy: ckPolicy, storeAbs, remoteRepo: repos[host]!, url: h => repos[h]!, hqRepoAbs: world.hq }),
      };
      const at = (min: number): ConductorDeps => ({
        dir,
        now: new Date(baseTime + min * 60_000),
        runId: `sim-${min}`,
        policy,
        checkpoint: ckPolicy,
        ports,
      });

      // 1. Harvest missing-proof-evidence -> autopsy cards it -> nodeCards marks carded -> checkpoint pull/prune must NOT prune checkpoint.
      nodeHarvest(at(0));
      out = null;
      nodeAutopsy(at(1));
      nodeCards(at(2));
      nodeCheckpoint(at(3));
      nodeHarvest(at(3));

      const afterCard = readLedger(at(3)).goals[GOAL]!;
      assert.equal(afterCard.status, 'carded');
      const ckAfterCard = readCheckpointState(at(3)).goals[GOAL];
      if (!ckAfterCard || ckAfterCard.head !== completedHead) {
        return simWorldFailure(
          `checkpoint was pruned after carded missing-proof-evidence (got ${ckAfterCard?.head ?? 'none'})`,
          'completed work checkpoint was deleted when goal became carded',
        );
      }

      // 2. RUN-DOCTOR triages the carded missing-proof-evidence goal (way: partial).
      const card = loadCard('run-doctor');
      const live = liveDeps(root);
      const docDeps: RunDoctorDeps = {
        monotonicNow: () => 0,
        desk: () => ({ store: fileDeskStore(join(root, 'desk'), () => baseTime), kinds: loadJobKinds(), prs: [] }),
        redGates: () => [],
        greens: () => new Map(),
        failedRuns: () => [],
        hosts: () => [],
        inflight: () => false,
        retry: live.retry,
        diagnoses: live.diagnoses,
        writeDiagnosis: live.writeDiagnosis,
        recordRunVisit: live.recordRunVisit,
        retries: live.retries,
        recordRetry: live.recordRetry,
        fleet: live.fleet,
        sendGoal: live.sendGoal,
        openRepair: live.openRepair,
        claimDone: () => true,
      };
      const docMemory = fileAgentMemory(root, card.id, card.supervisor);
      await tickAgent(card, createBody({ card, stateRoot: root }, docDeps), { memory: docMemory, post: () => 1, beat() {}, speak() {}, llm: null }, new Date(baseTime + 15 * 60_000));
      assert.equal(failures(root).some(r => r.ref === 'fleet-cause:missing-proof-evidence'), false, 'first missing-proof-evidence must not escalate');

      // 3. Harvest drains goal-queue triage -> sets goesOn: true & status: verified; placement resumes from completedHead on worker-b.
      nodeHarvest(at(16));
      const afterTriage = readLedger(at(16)).goals[GOAL]!;
      if (!afterTriage.goesOn) {
        return simWorldFailure(
          `partial triage did not keep completed work (goesOn=${String(afterTriage.goesOn)})`,
          'partial triage did not set goesOn=true',
        );
      }
      assert.equal(afterTriage.status, 'verified');

      nodePlace(at(17));
      assert.equal(launched.length, 1);
      const placedGoal = launched[0]!.goals[0]!;
      if (placedGoal.base !== completedHead) {
        return simWorldFailure(
          `resumed placement did not keep completed work base (expected ${completedHead}, got ${placedGoal.base ?? 'none'})`,
          'resumed placement lost completed work base commit',
        );
      }
      assert.ok(placedGoal.goal.includes('RESUME FROM CHECKPOINT'), 'resumed goal text includes checkpoint preface');
      assert.ok(placedGoal.goal.includes('Keep the completed work and arrange the missing proof scene'), 'resumed goal text includes missing-proof action');
      const seededFile = git(repos[currentHost]!, ['show', `${completedHead}:completed-work.ts`]);
      assert.equal(seededFile, 'export const done = true;');

      // 4. Next body arranges the missing proof scene and opens PR #77 -> goal becomes done, checkpoint is pruned, no repeat failure.
      out = JSON.stringify({ slots: 1, envelopes: [{ id: GOAL, state: 'done', summary: `CHILD_RESULT ${GOAL} pr=77 head=${'b'.repeat(12)} expect=green evidence=eln sim run supervisors/${GOAL} arranged missing proof scene`, pr: 77, head: 'b'.repeat(40) }] });
      nodeHarvest(at(21));
      nodeCheckpoint(at(22));
      const finished = readLedger(at(22)).goals[GOAL]!;
      assert.equal(finished.status, 'done');
      assert.equal(readCheckpointState(at(22)).goals[GOAL], undefined, 'checkpoint pruned once done');
      assert.equal(failures(root).some(r => r.ref === 'fleet-cause:missing-proof-evidence'), false);

      ctx.recorder.event('recovered', { goal: GOAL, head: completedHead, host: currentHost, pr: 77 });
      return { ok: true, data: { goal: GOAL, resumedBase: placedGoal.base, host: currentHost } };
    },
  },
];
