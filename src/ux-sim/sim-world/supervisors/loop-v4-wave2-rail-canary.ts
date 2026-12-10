// LOOP-V4-WAVE2-RAIL-CANARY — Migrate RAIL-CANARY to loop v4 (COS v4 #42029 pattern, seeds 1-5).
// Done when:
//   1. Main tick completes within decision budget (tick_budget_sec 90) even when probe retries or door work take long, offloading work to worker jobs.
//   2. Work executes in threads/jobs (observe, ladder, worker.jobs) with visible KPIs in canary.json and facts.
//   3. Verification (fixed / false rollback), HOLD handling (rails held -> deferred without losing regression; lifted -> worker executes), and recovery when a rollback verdict is reversed (restore-build -> verdict reversed, sha restored, rollbacks_per_sha_max kept) all hold.
//   4. A stopped main tick (>= canary_stall_after_min 15 min) opens one RUN-DOCTOR incident (`loop-stalled:rail-canary`) and merges repeats without duplicating.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readCases } from '../../../kit/case-ledger/index.js';
import { parseCanaryPack, readCanaryState, type CanaryWorkerJob } from '../../../kit/canary/index.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';
import { readLoopThreads, stalledLoopAgents } from '../../../kit/loop-threads/index.js';
import { createBody as createRunDoctorBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createCanaryBody, type CanaryDeps, type CanaryWorkerCollection, type RunResult } from '../../../loop-agent/v3/canary-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const CANARY = 'rail-canary';
const RUN_DOCTOR = 'run-doctor';
const T0 = Date.parse('2026-12-08T00:00:00Z');
const minMs = (m: number) => m * 60 * 1000;
const secMs = (s: number) => s * 1000;
const dirOf = (sha: string) => `versions/0.4.7-dev.0-${sha.slice(0, 12)}`;
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-V4-WAVE2-RAIL-CANARY',
  title: 'RAIL-CANARY v4 worker ladder, decision budget, HOLD, rollback verdict reversal, and RUN-DOCTOR stall detection',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const seedHex = Math.abs(ctx.seed).toString(16).padStart(8, '0');
    const A = `${seedHex}a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1`.slice(0, 40);
    const B = `${seedHex}b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2`.slice(0, 40);
    const C = `${seedHex}c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3`.slice(0, 40);
    const Z = `${seedHex}f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0`.slice(0, 40);

    const root = join(ctx.universeRoot, `canary-v4-${ctx.seed}`);
    const stateRoot = join(root, 'state');
    mkdirSync(stateRoot, { recursive: true });

    let simNowMs = T0;
    let tickClockMs = 1_000_000;
    const install = { commit: A, previous: dirOf(Z), installedAt: new Date(T0 - minMs(60)).toISOString(), versionDir: dirOf(A) };
    let badBuild: string | null = null;
    let slowReads = false;
    let holdReason: string | null = null;
    const dispatchedJobs: CanaryWorkerJob[] = [];
    const settledQueue: CanaryWorkerCollection[] = [];

    const canaryDeps: CanaryDeps = {
      pack: () => parseCanaryPack(readFileSync(join(REPO, 'graphs', 'policies', 'rail-canary.yaml'), 'utf8')).pack!,
      installRecord: () => ({ ...install }),
      clock: () => tickClockMs,
      threads: () => readLoopThreads(CANARY, join(REPO, 'graphs', 'loop-agents')),
      holdOn: () => holdReason,
      worker: {
        run(job) {
          dispatchedJobs.push(job);
          return { status: 'queued' };
        },
        collect() {
          return settledQueue.splice(0);
        },
      },
      run(argv): RunResult {
        const line = argv.join(' ');
        if (line.includes('side ls --json')) {
          if (slowReads) tickClockMs += secMs(80);
          const bad = install.commit === badBuild;
          return { code: 0, stdout: JSON.stringify({ panes: [{ seat: bad ? null : 'OP' }, { seat: bad ? null : 'HAND-1' }, { seat: bad ? null : 'HAND-2' }] }), stderr: '', timedOut: false };
        }
        if (line.includes('config --get remote.origin.url')) return { code: 0, stdout: 'git@github.com:joosung80/elanous-agent.git\n', stderr: '', timedOut: false };
        if (line.includes('loop agent lint guardian')) return { code: 0, stdout: 'ok\n', stderr: '', timedOut: false };
        if (line.includes('self-update --rollback')) {
          const cur = install.versionDir;
          const prev = install.previous;
          const nextCommit = [A, B, C, Z].find(s => prev.includes(s.slice(0, 12))) ?? A;
          Object.assign(install, { commit: nextCommit, versionDir: prev, previous: cur, installedAt: new Date(simNowMs).toISOString() });
          return { code: 0, stdout: JSON.stringify({ exitCode: 0, current: prev }), stderr: '', timedOut: false };
        }
        return { code: 0, stdout: '', stderr: '', timedOut: false };
      },
      readFile(p) {
        if (p.endsWith('land-graph/fired.json')) {
          return { text: JSON.stringify({ progressAt: new Date(simNowMs - minMs(2)).toISOString() }), mtimeMs: simNowMs - minMs(2) };
        }
        if (p.endsWith('fed-state/snapshots/latest.json')) {
          const h = install.commit === badBuild ? 0 : 6;
          return { text: JSON.stringify({ totals: { hands: { idle: h, holding: 0, working: 0, noPane: 6 - h } } }), mtimeMs: simNowMs - minMs(1) };
        }
        return null;
      },
      sensor: () => 10,
      sleep: async () => { tickClockMs += secMs(60); },
      suspects: (_repo, from, to) => [{ pr: 44014, sha: to, title: `suspect ${from.slice(0, 6)}..${to.slice(0, 6)}` }],
      post: () => 1,
      vars: { stateRoot, installRoot: join(root, 'install'), hqRepo: '/hq', uid: '501', eln: ['bun', '/pkg/bin/elanous.mjs'] },
    };

    const canaryCard = loadCard(CANARY);
    const canaryBody = createCanaryBody({ stateRoot, card: canaryCard }, canaryDeps);
    const canaryPorts: AgentPorts = {
      memory: fileAgentMemory(stateRoot, CANARY, canaryCard.supervisor),
      post: () => 1,
      beat: () => {},
      holdOn: () => holdReason,
    };

    const incidents = liveIncidentIo(stateRoot, () => 1);
    const doctorCard = loadCard(RUN_DOCTOR);
    const doctorDeps: RunDoctorDeps = {
      redGates: () => [],
      greens: () => new Map(),
      failedRuns: () => [],
      hosts: () => [],
      inflight: () => false,
      diagnoses: () => [],
      writeDiagnosis: () => {},
      recordRunVisit: () => {},
      retries: () => [],
      retry: () => ({ ok: false, line: 'sim' }),
      recordRetry: () => {},
      loopStalls: (now: Date) => stalledLoopAgents(stateRoot, join(REPO, 'graphs', 'loop-agents'), now.getTime())
        .filter(s => s.agent === CANARY),
    };
    const doctorBody = createRunDoctorBody({ stateRoot, card: doctorCard }, doctorDeps);
    const doctorPorts: AgentPorts = {
      memory: fileAgentMemory(stateRoot, RUN_DOCTOR, doctorCard.supervisor),
      post: () => 1,
      beat: () => {},
      ...(incidents ? { incidents } : {}),
    };

    const tickCanary = async (min: number) => {
      simNowMs = T0 + minMs(min);
      return (await supervisorTick(canaryCard, canaryBody, canaryPorts, new Date(simNowMs))).report;
    };
    const tickDoctor = async (min: number) => {
      simNowMs = T0 + minMs(min);
      return (await supervisorTick(doctorCard, doctorBody, doctorPorts, new Date(simNowMs))).report;
    };
    const canaryJson = () => JSON.parse(readFileSync(join(agentHome(stateRoot, CANARY), 'canary.json'), 'utf8')) as {
      kpi: { canary_fail_to_rollback_minutes: number; false_rollbacks: number };
      budget: { limitSec: number; usedSec: number; deferred: number };
      threads: Array<{ id: string; usedSec: number | null; budgetSec: number; lagMin: number | null; done: number; deferred: number; over: number }>;
      threadKpi: { observeLagMin: number | null; ladderLagMin: number | null; workerJobsOpen: number; workerJobsDone: number };
      worker?: { jobs: CanaryWorkerJob[] };
    };

    // 1. Healthy baseline on A
    await tickCanary(0);
    await tickCanary(5);

    // 2. Swap to failing B with slow probes + HOLD active -> bounded tick budget + HELD worker job (no rollback)
    Object.assign(install, { previous: dirOf(A), versionDir: dirOf(B), commit: B, installedAt: new Date(T0 + minMs(6)).toISOString() });
    badBuild = B;
    slowReads = true;
    holdReason = 'H-RAIL-HOLD';
    const budgetReport = await tickCanary(7);
    slowReads = false;
    const heldJson = canaryJson();
    const budgetBounded = heldJson.budget.limitSec === 90 && heldJson.budget.deferred > 0 && heldJson.budget.usedSec <= 100 && install.commit === B;
    const holdRespected = heldJson.worker?.jobs.some(j => j.status === 'held' && j.sha === B.slice(0, 12)) === true && budgetReport.acted.length === 0;

    // 3. Lift HOLD -> worker executes restart, then after restart_settle_min executes rollback, then verify marks fixed
    holdReason = null;
    await tickCanary(8);
    const restartQueued = dispatchedJobs.some(j => j.action === 'restart' && j.sha === B.slice(0, 12));
    settledQueue.push({
      id: `${B.slice(0, 12)}:restart`, action: 'restart', sha: B.slice(0, 12), targetSha: null, probes: ['seat-panes', 'fed-hands'], status: 'done', line: 'restart worker done', at: new Date(T0 + minMs(8)).toISOString(),
    });
    await tickCanary(14);
    const rollbackQueued = dispatchedJobs.some(j => j.action === 'rollback' && j.sha === B.slice(0, 12));

    // Worker performs rollback B -> A
    Object.assign(install, { commit: A, versionDir: dirOf(A), previous: dirOf(B), installedAt: new Date(T0 + minMs(15)).toISOString() });
    settledQueue.push({
      id: `${B.slice(0, 12)}:rollback`, action: 'rollback', sha: B.slice(0, 12), targetSha: A.slice(0, 12), probes: ['seat-panes', 'fed-hands'], status: 'done', line: 'rollback worker done',
    });
    await tickCanary(16);
    const stateAfterRollback = readCanaryState(agentHome(stateRoot, CANARY));
    const verifiedFixed = stateAfterRollback.rollbacks.length === 1 && stateAfterRollback.rollbacks[0]?.verdict === 'fixed';
    const visibleJson = canaryJson();
    const visibleThreadKpi = visibleJson.threads.map(t => t.id).join(',') === 'observe,ladder' && visibleJson.threadKpi.workerJobsDone >= 2;

    // 4. Reverse rollback verdict via restore-build (external fault cleared -> B restored and verified healthy, limit preserves rollbacks_per_sha_max)
    badBuild = null;
    const restoreRes = await canaryBody.actions['restore-build']!.run('RAIL', {
      now: new Date(T0 + minMs(18)),
      card: canaryCard,
      state: canaryPorts.memory.readState(),
      recall: null,
      level: 'live',
      obs: { kpi: 0, subjects: [], facts: [] },
      by: 'OP',
    });
    await tickCanary(20);
    const reversedState = readCanaryState(agentHome(stateRoot, CANARY));
    const reversedJson = canaryJson();
    const reversedOk = restoreRes.ok && install.commit === B && reversedState.rollbacks[0]?.verdict === 'reversed' && reversedJson.kpi.canary_fail_to_rollback_minutes === 0 && reversedState.bad.includes(B.slice(0, 12));

    // 5. Stopped main tick -> RUN-DOCTOR opens ONE `loop-stalled:rail-canary` incident at +15 min, merges repeats, clears on resume
    const stallOwners = (): string[] => readCases(stateRoot, 'incident')
      .filter(c => c.id === `loop-stalled:${CANARY}` && c.state !== 'resolved')
      .map(c => c.owner);
    await tickDoctor(25);
    const beforeStall = stallOwners();
    await tickDoctor(35);
    const atThreshold = stallOwners();
    await tickDoctor(37);
    const afterRepeat = stallOwners();

    await tickCanary(38);
    const openIncidents = stallOwners();

    const checks = [
      { reason: 'main tick completes within decision budget and offloads probe retries', got: budgetBounded, want: true },
      { reason: 'HOLD prevents ladder execution until lifted', got: holdRespected, want: true },
      { reason: 'ladder worker executes restart and rollback with visible threads and KPIs', got: [restartQueued, rollbackQueued, verifiedFixed, visibleThreadKpi], want: [true, true, true, true] },
      { reason: 'rollback verdict reversal restores build cleanly and preserves limit', got: reversedOk, want: true },
      { reason: 'stopped main tick opens one RUN-DOCTOR incident without duplicating', got: [beforeStall, atThreshold, afterRepeat, openIncidents.length], want: [[], ['RUN-DOCTOR'], ['RUN-DOCTOR'], 1] },
    ];
    for (const check of checks) ctx.recorder.event('done-when', { ...check, pass: JSON.stringify(check.got) === JSON.stringify(check.want) });
    const failed = checks.find(c => JSON.stringify(c.got) !== JSON.stringify(c.want));
    return failed ? fail(failed.reason, { got: failed.got, want: failed.want }) : { ok: true };
  },
}];
