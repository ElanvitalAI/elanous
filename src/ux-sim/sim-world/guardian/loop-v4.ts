// SIM-WORLD guardian · LOOP-V4-WAVE2-GUARDIAN — Migrate GUARDIAN to loop v4.
// Verifies across seeds 1-5:
//   1. agent.yaml sets sub_detached: 1 and livePulseDeps enables detached sub-job launch inside pulse_budget_sec.
//   2. Main tick completes within its decision budget (slow inline subs defer past pulse_budget_sec and run next pulse; detached jobs never block the main tick).
//   3. Work executes in detached jobs with visible KPIs (`last-pulse.json` budget, jobs[], kpi[], subs_kpi_breached, retry + one sub incident).
//   4. A stopped main tick opens exactly one RUN-DOCTOR incident (`loop-stalled:guardian`) at the stall_watch deadline.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { gp, guardianDef, resetGuardianDef } from '../../../guardian-agent/def.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { livePulseDeps, runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import type { SubAgentId } from '../../../guardian-agent/subagents.js';
import { readPulseSnapshot } from '../../../guardian-agent/world.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { stalledLoopAgents } from '../../../kit/loop-threads/index.js';
import { createBody as createRunDoctorBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { contractKpiReadings } from '../../../loop-agent/v3/listed.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { appendOnce } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const SCENARIO_ID = 'LOOP-V4-WAVE2-GUARDIAN';
const REPO = resolve(import.meta.dir, '../../../..');
// Source: ms/min and sec/min time units (내부 문서 `LOOP-AGENT-V4`)
const MIN_MS = 60_000;
const MS_PER_SEC = 1000;
// Source: #42214 GUARDIAN-V4 sim child output contract
const CHILD_OK_JSON = '{"kpi":{"value":"ok","ok":true},"actions":[]}';
const T0 = new Date('2026-12-08T00:00:00.000Z');

export type GuardianLoopV4Evidence = {
  readonly subDetachedPolicy: number;
  readonly pulseBudgetSec: number;
  readonly liveSubLaunchEnabled: boolean;
  readonly liveSubBudgetMs: number | null;
  readonly liveSubRetryMax: number | null;
  readonly budgetDeferredCount: number;
  readonly budgetRecoveredCount: number;
  readonly detachedTick1RunningJobs: number;
  readonly detachedTick1Spawned: number;
  readonly detachedTick2OkJobs: number;
  readonly detachedRetryInFlight: boolean;
  readonly detachedTick3Incidents: readonly string[];
  readonly subsKpiBreached: number | null;
  readonly stallOwnersTimeline: readonly (readonly string[])[];
};

function makeDeps(
  stateRoot: string,
  now: Date,
  probes: HostProbe[],
  posts: Array<{ key: string; to: string; body: string }>,
  extra: Partial<PulseDeps> = {},
): PulseDeps {
  const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const recordPost = (key: string, to: string, body: string) => {
    posts.push({ key, to, body });
    return posts.length;
  };
  const view: GuardianView = { now, probes, procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] };
  const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: recordPost, audit: () => {} };
  return {
    stateRoot,
    now,
    memory,
    probes: () => probes,
    fuelSnapshot: () => null,
    credentials: () => [],
    scanSecrets: () => [],
    refreshFuel: () => {},
    supervisors: () => [],
    post: recordPost,
    heavy: () => ({ view, ports, close: () => {} }),
    beat: () => {},
    ...extra,
  };
}

async function waitForDetachedChildren(dir: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const specCount = guardianDef().subs.length;
  while (Date.now() < deadline) {
    let rcCount = 0;
    try {
      for (const id of guardianDef().subs.map(s => s.id)) {
        if (existsSync(join(dir, `${id}.rc`))) rcCount++;
      }
    } catch { /* directory may not exist yet */ }
    if (rcCount >= specCount) return;
    // Source: sim polling interval for spawned /bin/sh children (#42214)
    await Bun.sleep(50);
  }
}

async function waitForSingleRc(file: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) return;
    // Source: sim polling interval for spawned /bin/sh child (#42214)
    await Bun.sleep(50);
  }
}

async function runGuardianLoopV4Scenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `loop-v4-${ctx.engine}-s${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  resetGuardianDef();

  // Seed-varied synthetic host load well inside policy bound to confirm seed invariance.
  const seedLoadOffset = (ctx.seed % 3) + 1;
  const probes: HostProbe[] = [
    { host: 'host-alpha', reachable: true, load1: seedLoadOffset, ncpu: 16 },
    { host: 'host-beta', reachable: true, load1: seedLoadOffset + 1, ncpu: 16 },
  ];

  const def = guardianDef({ stateRoot: root });
  const subDetachedPolicy = gp('sub_detached');
  const pulseBudgetSec = gp('pulse_budget_sec');
  const subBudgetSec = gp('sub_tick_budget_sec');
  const subRetryMax = gp('sub_retry_max');

  // 1. Live wiring check: sub_detached=1 configures livePulseDeps().subLaunch with policy bounds.
  const prevStateEnv = process.env.ELANOUS_STATE_DIR;
  let liveSubLaunchEnabled = false;
  let liveSubBudgetMs: number | null = null;
  let liveSubRetryMax: number | null = null;
  const liveRoot = join(root, 'live-wire');
  mkdirSync(liveRoot, { recursive: true });
  process.env.ELANOUS_STATE_DIR = liveRoot;
  const live = livePulseDeps(T0);
  try {
    const cfg = live.subLaunch?.() ?? null;
    liveSubLaunchEnabled = cfg !== null;
    liveSubBudgetMs = cfg?.budgetMs ?? null;
    liveSubRetryMax = cfg?.retryMax ?? null;
  } finally {
    live.close();
    if (prevStateEnv === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevStateEnv;
  }

  // 2. Main tick completes within its decision budget (defers late inline subs past pulse_budget_sec, catches up next tick).
  const budgetRoot = join(root, 'budget');
  const budgetPosts: Array<{ key: string; to: string; body: string }> = [];
  let synthClock = 0;
  // Source: simulated slow sub step (100 s/read) matching src/guardian-agent/pulse-budget.sim.test.ts
  const slowClock = () => (synthClock += 100_000);
  const b1 = runResidentPulse(makeDeps(budgetRoot, T0, probes, budgetPosts, { clock: slowClock }));
  const b1Snap = readPulseSnapshot(budgetRoot);
  const budgetDeferred = b1.deferred ?? [];
  const b2 = runResidentPulse(makeDeps(budgetRoot, new Date(T0.getTime() + 3 * MIN_MS), probes, budgetPosts, { clock: () => T0.getTime() + 3 * MIN_MS }));
  const b2Snap = readPulseSnapshot(budgetRoot);
  const budgetRecoveredCount = budgetDeferred.filter(id => b2.spawned.some(s => s.startsWith(`${id}(`))).length;

  // 3. Detached jobs + visible KPIs + failure retry + single incident.
  const jobRoot = join(root, 'detached');
  const subDir = join(jobRoot, 'subs');
  const jobPosts: Array<{ key: string; to: string; body: string }> = [];
  const launch = () => ({
    dir: subDir,
    argvFor: (agent: SubAgentId): readonly string[] =>
      // Source: graphs/loop-agents/guardian/agent.yaml sub_retry_max = 1 (#42214 detached child sim)
      agent === 'pulse' ? ['/bin/sh', '-c', 'exit 3'] : ['/bin/sh', '-c', `sleep 0.15; echo '${CHILD_OK_JSON}'`],
    budgetMs: subBudgetSec * MS_PER_SEC,
    retryMax: subRetryMax,
  });

  const t1 = runResidentPulse(makeDeps(jobRoot, T0, probes, jobPosts, { subLaunch: launch }));
  const snap1 = readPulseSnapshot(jobRoot);
  const detachedTick1RunningJobs = (snap1?.jobs ?? []).filter(j => j.mode === 'detached' && j.status === 'running').length;

  // Source: #42214 bounded settle wait for 0.15s synthetic /bin/sh children
  await waitForDetachedChildren(subDir, 10_000);
  const t2 = runResidentPulse(makeDeps(jobRoot, new Date(T0.getTime() + MIN_MS), probes, jobPosts, { subLaunch: launch }));
  const snap2 = readPulseSnapshot(jobRoot);
  const detachedTick2OkJobs = (snap2?.jobs ?? []).filter(j => j.mode === 'detached' && j.status === 'ok' && j.ok === true).length;
  const detachedRetryInFlight = (snap2?.jobs ?? []).some(j => j.id === 'pulse' && j.status === 'running' && j.attempt === 2);

  await waitForSingleRc(join(subDir, 'pulse.rc'), 5_000);
  const t3 = runResidentPulse(makeDeps(jobRoot, new Date(T0.getTime() + 2 * MIN_MS), probes, jobPosts, { subLaunch: launch }));
  const snap3 = readPulseSnapshot(jobRoot);
  const subsBreachedKpi = def.kpis.find(k => k.name === 'subs_kpi_breached');
  const [breachReading] = subsBreachedKpi
    ? contractKpiReadings([subsBreachedKpi], join(jobRoot, 'loop-agents', GUARDIAN_ID), T0.getTime() + 2 * MIN_MS, gp('elan_kpi_max_age_min'))
    : [];
  const subsKpiBreached = breachReading?.reading?.kind === 'value' ? breachReading.reading.value : null;

  // 4. Stopped main tick opens exactly one RUN-DOCTOR incident.
  const stallRoot = join(root, 'stall');
  const stallState = join(stallRoot, 'state');
  mkdirSync(join(stallRoot, 'msg'), { recursive: true });
  mkdirSync(stallState, { recursive: true });
  let stallNow = T0.getTime() + ctx.seed * MIN_MS;
  const store = new MsgStore(join(stallRoot, 'msg', 'messages.db'), { now: () => new Date(stallNow) });
  const rdCard = loadCard('run-doctor');
  const mailIo = liveIncidentIo(stallState, (key, to, body, meta) => {
    const r = postIncidentMail(store, { from: 'INCIDENT', key, to, body, ...(meta ? { meta } : {}) });
    return r.fresh ? r.id : null;
  });
  const rdBody = createRunDoctorBody({ stateRoot: stallState, card: rdCard }, {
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
    loopStalls: (now) => stalledLoopAgents(stallState, join(REPO, 'graphs', 'loop-agents'), now.getTime()),
  } satisfies RunDoctorDeps);
  const rdPorts: AgentPorts = {
    memory: fileAgentMemory(stallState, rdCard.id, rdCard.supervisor),
    post: (key, to, body, kind = 'request') => {
      const w = appendOnce(store, key, () => ({ from: rdCard.address, to, body, kind, intent: 'request', refs: [key.slice(0, 200)] }));
      return w.fresh ? w.mail.id : null;
    },
    beat: () => {},
    ...(mailIo ? { incidents: mailIo } : {}),
  };
  const stallOwnersAt = async (offsetMin: number): Promise<string[]> => {
    stallNow = T0.getTime() + (ctx.seed + offsetMin) * MIN_MS;
    await supervisorTick(rdCard, rdBody, rdPorts, new Date(stallNow));
    return readCases(stallState, 'incident').filter(c => c.id === 'loop-stalled:guardian').map(c => c.owner);
  };
  const stallOwnersTimeline: string[][] = [];
  try {
    stallOwnersTimeline.push(await stallOwnersAt(0));
    const gHome = agentHome(stallState, 'guardian');
    mkdirSync(gHome, { recursive: true });
    writeFileSync(join(gHome, 'last-pulse.json'), JSON.stringify({ at: new Date(T0.getTime() + ctx.seed * MIN_MS).toISOString() }));
    // Source: graphs/loop-agents/guardian/agent.yaml stall_watch.stall_after_min = 10
    stallOwnersTimeline.push(await stallOwnersAt(9));
    stallOwnersTimeline.push(await stallOwnersAt(10));
    stallOwnersTimeline.push(await stallOwnersAt(11));
  } finally {
    store.close();
    rmSync(subDir, { recursive: true, force: true });
    resetGuardianDef();
  }

  const evidence: GuardianLoopV4Evidence = {
    subDetachedPolicy,
    pulseBudgetSec,
    liveSubLaunchEnabled,
    liveSubBudgetMs,
    liveSubRetryMax,
    budgetDeferredCount: budgetDeferred.length,
    budgetRecoveredCount,
    detachedTick1RunningJobs,
    detachedTick1Spawned: t1.spawned.length,
    detachedTick2OkJobs,
    detachedRetryInFlight,
    detachedTick3Incidents: t3.subIncidents ?? [],
    subsKpiBreached,
    stallOwnersTimeline,
  };
  ctx.recorder.event('guardian.loop-v4', evidence);

  // Source: graphs/loop-agents/guardian/agent.yaml LOOP-V4-WAVE2-GUARDIAN expectations
  const expectedSubCount = def.subs.length;
  const failures: string[] = [];
  if (subDetachedPolicy !== 1) failures.push(`sub_detached=${subDetachedPolicy} (want 1)`);
  if (!liveSubLaunchEnabled || liveSubBudgetMs !== subBudgetSec * MS_PER_SEC || liveSubRetryMax !== subRetryMax) {
    failures.push(`liveSubLaunch=${liveSubLaunchEnabled} budgetMs=${liveSubBudgetMs} retryMax=${liveSubRetryMax}`);
  }
  if (!b1Snap?.budget || b1Snap.budget.limitSec !== pulseBudgetSec || b1Snap.budget.deferred.length === 0 || !b1Snap.jobs?.some(j => j.status === 'deferred')) {
    failures.push(`budget deferral snapshot invalid: ${JSON.stringify(b1Snap?.budget)}`);
  }
  if (!b2Snap?.budget?.withinBudget || budgetRecoveredCount !== budgetDeferred.length || b2.deferred !== undefined) {
    failures.push(`budget recovery failed: deferred=${JSON.stringify(b2.deferred)} recovered=${budgetRecoveredCount}/${budgetDeferred.length}`);
  }
  if (t1.spawned.length !== 0 || detachedTick1RunningJobs !== expectedSubCount) {
    failures.push(`tick1 detached launch expected ${expectedSubCount} running jobs & 0 spawned, got running=${detachedTick1RunningJobs} spawned=${t1.spawned.length}`);
  }
  if (detachedTick2OkJobs < expectedSubCount - 1 || !detachedRetryInFlight || (t2.subIncidents?.length ?? 0) !== 0) {
    failures.push(`tick2 harvest expected >=${expectedSubCount - 1} ok jobs & pulse retry, got ok=${detachedTick2OkJobs} retry=${detachedRetryInFlight}`);
  }
  if (JSON.stringify(t3.subIncidents ?? []) !== '["pulse"]' || subsKpiBreached !== 1 || snap3?.kpi.find(k => k.agent === 'pulse')?.ok !== false) {
    failures.push(`tick3 incident/KPI visibility failed: incidents=${JSON.stringify(t3.subIncidents)} breached=${subsKpiBreached}`);
  }
  if (JSON.stringify(stallOwnersTimeline) !== '[[],[],["RUN-DOCTOR"],["RUN-DOCTOR"]]') {
    failures.push(`stall incident timeline=${JSON.stringify(stallOwnersTimeline)}`);
  }

  return failures.length === 0
    ? { ok: true }
    : { ok: false, reason: 'GUARDIAN loop v4 verification failed', diff: failures.join('; ') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENARIO_ID,
  title: 'GUARDIAN loop v4: main tick stays in budget, sub work runs in detached jobs with visible KPIs, stopped main tick opens one RUN-DOCTOR incident',
  run: runGuardianLoopV4Scenario,
}];
