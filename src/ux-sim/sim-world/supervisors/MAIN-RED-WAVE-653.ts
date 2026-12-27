import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { loadScaleState } from '../../../kit/loop-scale-out/index.js';
import { readCapsuleReceipts } from '../../../kit/loop-scale-out/capsule-executor.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { KIND_RUNNERS, elanOrganObserveWith } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import type { ScaleDispatchPorts } from '../../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const graphs = join(import.meta.dir, '../../../../graphs');
const cachedAgent = lintAgentDir(join(graphs, 'loop-agents/tc-super-agent'), { triggersDir: join(graphs, 'triggers') }).compiled;
const cachedOrgans = loadOrgans(undefined, undefined, []).flatMap(row => (row.spec ? [row.spec] : []));

const mainRedWave653Scene: SimWorldScenario = {
  id: 'MAIN-RED-WAVE-653',
  title: 'Crash after saveScaleState resumes execution or reports not-run reason; real listed tick breaches reassign cap',
  async run(ctx) {
    const agent = cachedAgent;
    if (!agent?.scale || !agent.elan?.brain) throw new Error('Missing TC scale or brain policy');
    const stateRoot = ctx.universeRoot;
    const home = join(stateRoot, 'loop-agents', agent.id);
    const release = join(stateRoot, 'release');
    rmSync(home, { recursive: true, force: true });
    rmSync(release, { recursive: true, force: true });
    rmSync(join(stateRoot, 'worker-registry.sqlite'), { force: true });
    mkdirSync(home, { recursive: true });
    const start = Date.parse('2026-12-20T00:00:00Z');
    let nowMs = start;

    mkdirSync(release, { recursive: true });
    const board = new Database(join(release, 'features.sqlite'));
    board.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, owner TEXT);
      CREATE TABLE assignments (feature_id TEXT, version TEXT, status TEXT, owner TEXT, updated_at TEXT, priority TEXT);
      CREATE TABLE release_schedules (version TEXT, cut_at TEXT);
      INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-21T00:00:00.000Z')`);
    const wait = (cell: string, since = nowMs) => {
      board.run('INSERT INTO features VALUES (?, ?)', [cell, agent.address]);
      board.run("INSERT INTO assignments VALUES (?, '0.4.20', 'yellow', NULL, ?, 'P1')", [cell, new Date(since).toISOString()]);
    };

    const executed: string[] = [];
    let room = 0;
    let stopAfterLeaseSave = false;
    let failDoor = false;
    let forceOrganError = false;
    const scalePorts: ScaleDispatchPorts = {
      registryDir: stateRoot,
      hosts: () => [
        { name: `worker-${ctx.seed}-a`, healthy: true, freeSlots: room },
        { name: `worker-${ctx.seed}-b`, healthy: true, freeSlots: room },
      ],
      budgetGate: { authorize: () => ({ ok: true }) },
      postCard: () => {},
      afterLeaseSave: () => {
        if (stopAfterLeaseSave) throw new Error('Process stopped after saveScaleState');
      },
      runner: {
        run: async ({ invocation }) => {
          executed.push(invocation.args[invocation.args.indexOf('--prompt') + 1]!);
          if (failDoor) return { ok: false, exitCode: 1, summary: 'Synthetic door failed', reason: 'door-failed' };
          return { ok: true, exitCode: 0, summary: 'Synthetic door completed' };
        },
      },
    };

    const observe = elanOrganObserveWith({
      mail: () => undefined,
      liveness: () => false,
      railProbe: () => false,
      organs: () => cachedOrgans,
    });
    const dispatch = KIND_RUNNERS['loop-scale-out.dispatch']!;
    const pick = { action: 'scale-dispatch', target: 'self', why: 'Reassign waiting work' };
    const key = 'scale-dispatch:self';
    const prompts: string[] = [];

    const tick = async (minutes: number) => {
      nowMs = start + minutes * 60_000;
      const idle = async () => ({ summary: {}, text: 'Idle', acted: false });
      return runListedTick({
        agentId: agent.id,
        compiled: agent,
        stateRoot,
        home,
        level: 'live',
        supervisor: 'OP',
        wall: budget('none', {}),
        startedMs: nowMs,
        nowMs,
        now: () => new Date(nowMs),
        scalePorts,
        runners: { ...KIND_RUNNERS, 'board.read': idle, 'elan-organ.observe': observe, 'risk-report.respond': idle },
        deps: async () => {
          if (stopAfterLeaseSave || forceOrganError) throw new Error('Process stopped before organ settle');
          return {
            agentId: agent.id,
            existence: agent.address,
            build: () => null,
            contract: { write: () => {}, missing: () => {} },
            brain: () => ({
              complete: async (_system, user) => {
                prompts.push(user);
                return { model: agent.elan!.brain!.model, text: JSON.stringify({ picks: [pick], missing: [] }) };
              },
            }),
          };
        },
      });
    };

    const readScaleState = () => {
      const db = new WorkerRegistryStore(join(stateRoot, 'worker-registry.sqlite'));
      try { return loadScaleState(db, agent.id); } finally { db.close(); }
    };

    try {
      // 1. Real listed tick breaches capsule_reassignments_max via expired leases + orphan worker row.
      for (let i = 0; i < 5; i++) wait(`EXPIRE-${i}`, start - 15 * 60_000);
      room = 3;
      stopAfterLeaseSave = true;
      await tick(0);
      stopAfterLeaseSave = false;
      const reg = new WorkerRegistryStore(join(stateRoot, 'worker-registry.sqlite'), () => new Date(start));
      try {
        reg.upsertHost({ name: `worker-${ctx.seed}-a` });
        reg.registerWorker({ id: `${agent.id}-orphan-653`, kind: 'cli', goal: 'orphan-653', parent: agent.id, host: `worker-${ctx.seed}-a`, isolation: 'isolated-session' });
      } finally { reg.close(); }

      room = 0;
      const breachTick = await tick(35);
      const stamp1 = JSON.parse(readFileSync(join(home, 'elan-picks.json'), 'utf8')).at as string;
      const scaleAfterBreach = JSON.parse(readFileSync(join(home, 'last-scale.json'), 'utf8')) as { reassignments?: number };
      board.run("DELETE FROM assignments WHERE feature_id LIKE 'EXPIRE-%'");
      await dispatch({ stateRoot, agentId: agent.id, nowMs, scalePorts });

      // 2. Crash right after saveScaleState (before executeLeasedCapsules), then resume on retry with same stamp.
      room = 1;
      wait('RESUME_ME');
      stopAfterLeaseSave = true;
      const crashed = await tick(36);
      stopAfterLeaseSave = false;
      const afterCrashExecuted = executed.slice();
      const crashedState = readScaleState();

      const resumed = await tick(36.5);
      const afterResumeExecuted = executed.slice();
      const resumedNode = resumed.walked.runs.find(r => r.node === 'dispatch');
      const receipts = readCapsuleReceipts(join(home, 'capsule-receipts.jsonl'));
      const { marks } = JSON.parse(readFileSync(join(home, 'elan-state.json'), 'utf8'));
      const outcome = JSON.parse(marks['elan:outcomes']).at(-1);

      // Replay with the same stamp after commit does not double-execute.
      const noDouble = await dispatch({ stateRoot, agentId: agent.id, nowMs: start + 36.6 * 60_000, scalePorts, picks: [{ ...pick, at: stamp1 }] });
      const afterNoDoubleExecuted = executed.slice();

      // 3. Crash right after saveScaleState, then let the lease expire before retry -> reports not-run reason (ok: false).
      const stamp2 = new Date(start + 40 * 60_000).toISOString();
      wait('EXPIRED_PICK');
      stopAfterLeaseSave = true;
      await dispatch({ stateRoot, agentId: agent.id, nowMs: start + 40 * 60_000, scalePorts, picks: [{ ...pick, at: stamp2 }] }).catch(() => {});
      stopAfterLeaseSave = false;
      const expiredRetry = await dispatch({ stateRoot, agentId: agent.id, nowMs: start + 43 * 60_000, scalePorts, picks: [{ ...pick, at: stamp2 }] });

      // 4. Crash right after saveScaleState, resume while active, door fails -> reports failed to execute (ok: false).
      board.run("DELETE FROM assignments WHERE feature_id = 'EXPIRED_PICK'");
      const stamp3 = new Date(start + 45 * 60_000).toISOString();
      wait('FAIL_RESUME');
      stopAfterLeaseSave = true;
      await dispatch({ stateRoot, agentId: agent.id, nowMs: start + 45 * 60_000, scalePorts, picks: [{ ...pick, at: stamp3 }] }).catch(() => {});
      stopAfterLeaseSave = false;
      failDoor = true;
      const failedResume = await dispatch({ stateRoot, agentId: agent.id, nowMs: start + 45.5 * 60_000, scalePorts, picks: [{ ...pick, at: stamp3 }] });
      failDoor = false;

      // 5. Crash right after leasing multiple capsules, then resume on retry with same stamp -> all active leases run.
      board.run("DELETE FROM assignments WHERE feature_id = 'FAIL_RESUME'");
      room = 2;
      const stamp4 = new Date(start + 50 * 60_000).toISOString();
      wait('MULTI_A');
      wait('MULTI_B');
      stopAfterLeaseSave = true;
      await dispatch({ stateRoot, agentId: agent.id, nowMs: start + 50 * 60_000, scalePorts, picks: [{ ...pick, at: stamp4 }] }).catch(() => {});
      stopAfterLeaseSave = false;
      const multiCrashedState = readScaleState();
      const multiResumed = await dispatch({ stateRoot, agentId: agent.id, nowMs: start + 50.5 * 60_000, scalePorts, picks: [{ ...pick, at: stamp4 }] });
      const afterMultiExecuted = executed.slice();

      const observed = {
        scaleAfterBreach,
        breachPicks: breachTick.picks,
        crashedDispatchOutcome: crashed.walked.runs.find(r => r.node === 'dispatch')?.outcome,
        afterCrashExecuted,
        crashedActiveCount: crashedState?.active.length ?? 0,
        crashedSavedPick: crashedState?.lastDispatchPick,
        resumedPicked: resumedNode?.picked?.[key],
        resumedActed: resumedNode?.acted,
        afterResumeExecuted,
        receipts: receipts.map(r => [r.shardKey, r.signed]),
        outcome,
        noDoublePicked: noDouble.picked?.[key],
        noDoubleActed: noDouble.acted,
        afterNoDoubleExecuted,
        expiredRetryPicked: expiredRetry.picked?.[key],
        expiredRetryActed: expiredRetry.acted,
        failedResumePicked: failedResume.picked?.[key],
        failedResumeActed: failedResume.acted,
        multiCrashedActiveCount: multiCrashedState?.active.length ?? 0,
        multiResumedPicked: multiResumed.picked?.[key],
        multiResumedActed: multiResumed.acted,
        afterMultiExecuted,
      };
      ctx.recorder.event('dispatch.crash-recovery', observed);

      const ok = (scaleAfterBreach.reassignments ?? 0) > agent.policies.capsule_reassignments_max!
        && breachTick.picks.includes('scale-dispatch self')
        && prompts.some(p => p.includes('capsule_reassignments') && p.includes('scale-dispatch'))
        && observed.crashedDispatchOutcome === 'error'
        && afterCrashExecuted.length === 0
        && observed.crashedActiveCount === 1
        && observed.crashedSavedPick?.shardKey === 'RESUME_ME@0.4.20'
        && resumedNode?.picked?.[key]?.ok === true
        && resumedNode?.acted === true
        && afterResumeExecuted.join() === 'RESUME_ME@0.4.20'
        && receipts.length === 1 && receipts[0]?.shardKey === 'RESUME_ME@0.4.20' && receipts[0].signed === true
        && outcome?.key === key && outcome?.result === 'done'
        && noDouble.picked?.[key]?.ok === true && noDouble.acted === false && afterNoDoubleExecuted.join() === 'RESUME_ME@0.4.20'
        && expiredRetry.picked?.[key]?.ok === false
        && expiredRetry.picked?.[key]?.line.includes('not executed')
        && expiredRetry.acted === false
        && failedResume.picked?.[key]?.ok === false
        && failedResume.picked?.[key]?.line.includes('failed to execute')
        && failedResume.acted === false
        && observed.multiCrashedActiveCount === 2
        && multiResumed.picked?.[key]?.ok === true
        && multiResumed.acted === true
        && executed.join() === 'RESUME_ME@0.4.20,FAIL_RESUME@0.4.20,MULTI_A@0.4.20,MULTI_B@0.4.20';

      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      board.close();
    }
  },
};

export const simWorldScenarios = [mainRedWave653Scene];
