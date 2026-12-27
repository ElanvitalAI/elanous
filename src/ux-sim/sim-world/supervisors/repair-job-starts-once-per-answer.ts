// REPAIR-JOB-STARTS-ONCE-PER-ANSWER — A waiting repair job starts again only when the preceding repair ends,
// the head changes, or a newer snapshot arrives; still-waiting repairs adopt the new head.
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landRepairUnitGoal } from '../../../kit/elan-organ/form-source.js';
import { liveRepairConductorFleet } from '../../../kit/elan-implement/live.js';
import { type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, liveSubmitAsk, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { capsuleRepoContext } from '../../../loop-agent/v3/scale-dispatch.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const HEAD_C = 'c'.repeat(40);

interface LaunchRecord {
  readonly key: string;
  readonly pr: string;
  readonly head: string;
  readonly attempt: number;
}

function repoSlug(): string | null {
  return capsuleRepoContext().env?.GH_REPO ?? null;
}

function writeLedger(root: string, goals: Record<string, Record<string, unknown>>): void {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals }, null, 2));
}

function readLedger(root: string): { goals: Record<string, Record<string, unknown>> } {
  return JSON.parse(readFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), 'utf8')) as {
    goals: Record<string, Record<string, unknown>>;
  };
}

function writeSnapshot(
  root: string,
  nowMs: number,
  prs: ReadonlyArray<{ number: number; head: string; branch: string }>,
  opts: { askedAt?: number; mtimeMs?: number } = {},
): void {
  const slug = repoSlug();
  const path = snapshotPath(root, { slug });
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({
      v: 1,
      slug,
      fetchedAt: nowMs,
      ...(opts.askedAt !== undefined ? { askedAt: opts.askedAt } : {}),
      prs: prs.map((p) => ({
        number: p.number,
        headRefOid: p.head,
        headRefName: p.branch,
        baseRefName: 'main',
        isCrossRepository: false,
        files: [{ path: 'src/ok.ts' }],
        labels: [],
      })),
    }),
  );
  if (opts.mtimeMs !== undefined) {
    const t = new Date(opts.mtimeMs);
    utimesSync(path, t, t);
  }
}

function tickDesk(root: string, nowMs: number, launches: LaunchRecord[]) {
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  const passLaunches: LaunchRecord[] = [];
  const report = liveDispatch(root, nowMs, {
    room: () => [{ host: 'sim-vm-1', free: 4, tags: ['test-run'] }],
    laneCap: () => 4,
    sameHead: () => () => null,
    launch: (job: Job) => {
      const rec: LaunchRecord = {
        key: job.key,
        pr: job.params.pr ?? '',
        head: job.params.head ?? '',
        attempt: job.attempt,
      };
      passLaunches.push(rec);
      launches.push(rec);
      return process.pid;
    },
  });
  for (const l of passLaunches) {
    runJobOnce(root, l.key, () => nowMs, { expectedAttempt: l.attempt });
  }
  return { report, passLaunches };
}

function submitRepair(root: string, pr: number, head: string, branch: string, nowMs: number): string {
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  const store = liveDeskStore(root);
  const kinds = loadJobKinds();
  const res = liveSubmitAsk(
    store,
    kinds,
    root,
    { kind: 'pr-repair', by: 'PR-LEAD', params: { pr: String(pr), head, branch } },
    nowMs,
    { find: () => null },
  );
  if (!res.submitted) {
    throw new Error(`expected pr-repair submit for #${pr} to queue a job`);
  }
  return res.submitted.job.key;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const t0 = Date.parse('2026-12-25T00:00:00.000Z');
  const kinds = loadJobKinds();
  const oldStateDir = process.env.ELANOUS_STATE_DIR;
  const oldStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const oldFactsLedger = process.env.RESOURCE_FACTS_LEDGER;
  const oldFactsPolicy = process.env.RESOURCE_FACTS_POLICY;
  const oldPhaseOff = process.env.ELANOUS_PHASE_OFF;
  const ledgerFile = join(ctx.universeRoot, 'hosts.jsonl');
  const policyFile = join(ctx.universeRoot, 'spots.json');
  process.env.RESOURCE_FACTS_LEDGER = ledgerFile;
  process.env.RESOURCE_FACTS_POLICY = policyFile;
  process.env.ELANOUS_PHASE_OFF = '1';
  writeFileSync(policyFile, JSON.stringify({ hosts: {} }));
  recordWorldEvents(
    [
      {
        event: 'world-actor' as const,
        at: new Date(t0).toISOString(),
        by: 'loop:guardian',
        actor: {
          id: 'host:sim-vm-1',
          kind: 'host' as const,
          mode: 'owner' as const,
          registered: true,
          host: 'sim-vm-1',
          owner: 'RES',
          meta: {
            health: 'healthy',
            registryState: 'active',
            registryHealth: 'ready',
            roles: ['gate', 'test'],
            tags: ['role:gate', 'role:test', 'test-run'],
            ncpu: 16,
            load1: 0,
            memAvailGb: 64,
            diskFreeMb: 100_000,
            factsAt: new Date(t0).toISOString(),
            readiness: {
              verdict: 'ready',
              at: new Date(t0).toISOString(),
              failed: [],
              passed: [...liveReadinessGate().contract!.checks.keys()],
            },
          },
        },
      },
    ],
    ledgerFile,
  );
  resetResourceFactsCache();

  try {

  // ── 1. C1a + E1a + E1c: prior repair running -> waiting repair held -> other PR unaffected -> restarts when prior ends ──
  const uPrior = join(ctx.universeRoot, 'prior-repair');
  try {
    mkdirSync(uPrior, { recursive: true });
    writeLedger(uPrior, {
      'LAND-REPAIR-101': {
        id: 'LAND-REPAIR-101',
        status: 'placed',
        repairHead: HEAD_A.slice(0, 12),
        at: new Date(t0).toISOString(),
        title: `PR #101 @ ${HEAD_A.slice(0, 12)} — refused land-repair: prior`,
      },
    });
    writeSnapshot(uPrior, t0, [
      { number: 101, head: HEAD_B, branch: 'fleet/pr-101' },
      { number: 201, head: HEAD_B, branch: 'fleet/pr-201' },
    ]);

    // E1a: same-PR repairs never overlap while LAND-REPAIR-101 is placed on HEAD_A
    const overlap = liveRepairConductorFleet(uPrior).enqueue({
      goal: landRepairUnitGoal(101, HEAD_B, 'land-repair', 'Repair this PR on its existing branch'),
      owner: 'PR-LEAD',
      target: 'conductor',
    });
    if (overlap.ok || !overlap.refused.startsWith('busy: LAND-REPAIR-101 does not cover head ')) {
      return simWorldFailure('E1-same-pr-overlap', `expected busy refusal for #101, got ${JSON.stringify(overlap)}`);
    }
    if (Object.keys(readLedger(uPrior).goals).length !== 1) {
      return simWorldFailure('E1-same-pr-row-count', 'expected only 1 row for PR #101 in ledger');
    }

    const launches: LaunchRecord[] = [];
    const key101 = submitRepair(uPrior, 101, HEAD_B, 'fleet/pr-101', t0);
    const p1 = tickDesk(uPrior, t0 + 1_000, launches);
    if (p1.passLaunches.length !== 1) {
      const ev = readFileSync(join(uPrior, 'gate-desk', 'events.jsonl'), 'utf8');
      return simWorldFailure('C1-prior-first-launch', `expected 1 launch on tick 1, got ${p1.passLaunches.length}: ${JSON.stringify(p1.report)} EV=${ev}`);
    }
    const afterT1 = liveDeskStore(uPrior).read(key101);
    if (afterT1?.status !== 'queued' || !afterT1.result?.why?.startsWith('repair-wait:')) {
      return simWorldFailure('C1-prior-wait-fact', `expected queued with repair-wait fact, got ${JSON.stringify(afterT1)}`);
    }

    // Subsequent ticks while prior repair is still placed: held, 0 launches
    for (let i = 1; i <= 3; i++) {
      const p = tickDesk(uPrior, t0 + (i + 1) * 1_000, launches);
      if (p.passLaunches.length !== 0 || p.report.held?.['pr-repair'] !== 1) {
        return simWorldFailure(
          'C1-prior-held',
          `tick ${i + 1}: expected 0 launches and held['pr-repair']=1, got launches=${p.passLaunches.length} held=${JSON.stringify(p.report.held)}`,
        );
      }
    }

    // E1c: other PR (#201) remains unaffected while #101 is held
    const key201 = submitRepair(uPrior, 201, HEAD_B, 'fleet/pr-201', t0 + 5_000);
    const pOther = tickDesk(uPrior, t0 + 6_000, launches);
    const job201 = liveDeskStore(uPrior).read(key201);
    if (
      pOther.passLaunches.length !== 1 ||
      pOther.passLaunches[0]!.pr !== '201' ||
      pOther.report.held?.['pr-repair'] !== 1 ||
      job201?.status !== 'done' ||
      job201.result?.rc !== 0
    ) {
      return simWorldFailure(
        'E1-other-pr-unaffected',
        `expected #201 to run & finish while #101 stays held, got launches=${JSON.stringify(pOther.passLaunches)} held=${JSON.stringify(pOther.report.held)} job201=${JSON.stringify(job201)}`,
      );
    }

    // Now prior repair finishes -> waiting repair restarts and succeeds
    const ledger = readLedger(uPrior);
    ledger.goals['LAND-REPAIR-101']!.status = 'done';
    writeLedger(uPrior, ledger.goals);
    const pAfterEnd = tickDesk(uPrior, t0 + 7_000, launches);
    const job101Done = liveDeskStore(uPrior).read(key101);
    if (
      pAfterEnd.passLaunches.length !== 1 ||
      pAfterEnd.passLaunches[0]!.pr !== '101' ||
      pAfterEnd.report.held?.['pr-repair'] !== undefined ||
      job101Done?.status !== 'done' ||
      job101Done.result?.rc !== 0
    ) {
      return simWorldFailure(
        'C1-prior-restarts-after-end',
        `expected #101 to restart & finish after prior ended, got launches=${JSON.stringify(pAfterEnd.passLaunches)} held=${JSON.stringify(pAfterEnd.report.held)} job=${JSON.stringify(job101Done)}`,
      );
    }
    ctx.recorder.event('c1-prior-repair', { launchesFor101: launches.filter((l) => l.pr === '101').length });
  } finally {
    rmSync(uPrior, { recursive: true, force: true });
  }

  // ── 2. C1b: head changes while prior repair is still running -> waiting repair restarts ──
  const uHead = join(ctx.universeRoot, 'head-change');
  try {
    mkdirSync(uHead, { recursive: true });
    writeLedger(uHead, {
      'LAND-REPAIR-102': {
        id: 'LAND-REPAIR-102',
        status: 'placed',
        repairHead: HEAD_A.slice(0, 12),
        at: new Date(t0).toISOString(),
        title: `PR #102 @ ${HEAD_A.slice(0, 12)} — refused land-repair: prior`,
      },
    });
    writeSnapshot(uHead, t0, [{ number: 102, head: HEAD_B, branch: 'fleet/pr-102' }]);
    const launches: LaunchRecord[] = [];
    submitRepair(uHead, 102, HEAD_B, 'fleet/pr-102', t0);
    tickDesk(uHead, t0 + 1_000, launches);
    const pHeld = tickDesk(uHead, t0 + 2_000, launches);
    if (pHeld.passLaunches.length !== 0 || pHeld.report.held?.['pr-repair'] !== 1) {
      return simWorldFailure('C1-head-change-prehold', `expected held before head change, got ${JSON.stringify(pHeld.report)}`);
    }
    // Snapshot moves PR #102 to HEAD_C (askedAt <= submittedAt so repairWaitHeld unholds it for dispatch)
    writeSnapshot(uHead, t0 + 3_000, [{ number: 102, head: HEAD_C, branch: 'fleet/pr-102' }], { askedAt: t0 - 1_000 });
    const pRestart = tickDesk(uHead, t0 + 3_000, launches);
    if (pRestart.passLaunches.length !== 1 || pRestart.report.held?.['pr-repair'] !== undefined) {
      return simWorldFailure(
        'C1-head-change-restart',
        `expected waiting repair to unhold & restart on head change, got launches=${pRestart.passLaunches.length} held=${JSON.stringify(pRestart.report.held)}`,
      );
    }
    ctx.recorder.event('c1-head-change', { launches: launches.length });
  } finally {
    rmSync(uHead, { recursive: true, force: true });
  }

  // ── 3. C1c: newer snapshot arrives -> waiting repair restarts ──
  const uSnap = join(ctx.universeRoot, 'newer-snapshot');
  try {
    mkdirSync(uSnap, { recursive: true });
    const launches: LaunchRecord[] = [];
    const key103 = submitRepair(uSnap, 103, HEAD_B, 'fleet/pr-103', t0);
    tickDesk(uSnap, t0 + 1_000, launches);
    for (let i = 1; i <= 2; i++) {
      const p = tickDesk(uSnap, t0 + (i + 1) * 1_000, launches);
      if (p.passLaunches.length !== 0 || p.report.held?.['pr-repair'] !== 1) {
        return simWorldFailure('C1-no-snapshot-held', `tick ${i + 1}: expected held without snapshot`);
      }
    }
    writeSnapshot(uSnap, t0 + 4_000, [{ number: 103, head: HEAD_B, branch: 'fleet/pr-103' }], { mtimeMs: t0 + 4_000 });
    const pSnap = tickDesk(uSnap, t0 + 4_000, launches);
    const job103 = liveDeskStore(uSnap).read(key103);
    if (pSnap.passLaunches.length !== 1 || job103?.status !== 'done' || job103.result?.rc !== 0) {
      return simWorldFailure(
        'C1-newer-snapshot-restarts',
        `expected restart on newer snapshot, got launches=${pSnap.passLaunches.length} job=${JSON.stringify(job103)}`,
      );
    }
    ctx.recorder.event('c1-newer-snapshot', { launches: launches.length });
  } finally {
    rmSync(uSnap, { recursive: true, force: true });
  }

  // ── 4. C1d: still-waiting (unplaced) repairs adopt the new head ──
  const uAdopt = join(ctx.universeRoot, 'adopt-head');
  try {
    mkdirSync(uAdopt, { recursive: true });
    for (const status of ['routed', 'written', 'verified'] as const) {
      writeLedger(uAdopt, {
        'LAND-REPAIR-104': {
          id: 'LAND-REPAIR-104',
          status,
          repairHead: HEAD_A.slice(0, 12),
          at: new Date(t0).toISOString(),
          title: `PR #104 @ ${HEAD_A.slice(0, 12)} — refused land-repair: old`,
          goal: 'old compiled goal',
          attempts: 1,
          joiners: ['first'],
        },
      });
      const res = liveRepairConductorFleet(uAdopt).enqueue({
        goal: landRepairUnitGoal(104, HEAD_B, 'land-repair', 'Repair this PR on its existing branch'),
        owner: 'PR-LEAD',
        target: 'conductor',
      });
      const goals = readLedger(uAdopt).goals;
      const row = goals['LAND-REPAIR-104'];
      if (
        !res.ok ||
        Object.keys(goals).length !== 1 ||
        !row ||
        row.status !== 'routed' ||
        row.repairHead !== HEAD_B.slice(0, 12) ||
        row.goal !== undefined ||
        !Array.isArray(row.joiners) ||
        !row.joiners.includes('first') ||
        !row.joiners.includes('PR-LEAD')
      ) {
        return simWorldFailure(
          'C1-adopt-new-head',
          `status=${status}: expected LAND-REPAIR-104 to adopt ${HEAD_B.slice(0, 12)}, got res=${JSON.stringify(res)} row=${JSON.stringify(row)}`,
        );
      }
    }
    ctx.recorder.event('c1-adopt-head', { statuses: ['routed', 'written', 'verified'] });
  } finally {
    rmSync(uAdopt, { recursive: true, force: true });
  }

  // ── 5. E1b: unreadable ledger retains existing retry behavior ──
  const uUnreadable = join(ctx.universeRoot, 'unreadable-ledger');
  try {
    mkdirSync(uUnreadable, { recursive: true });
    writeLedger(uUnreadable, {
      'LAND-REPAIR-106': {
        id: 'LAND-REPAIR-106',
        status: 'placed',
        repairHead: HEAD_A.slice(0, 12),
        at: new Date(t0).toISOString(),
        title: `PR #106 @ ${HEAD_A.slice(0, 12)} — refused land-repair: prior`,
      },
    });
    writeSnapshot(uUnreadable, t0, [{ number: 106, head: HEAD_B, branch: 'fleet/pr-106' }]);
    const launches: LaunchRecord[] = [];
    submitRepair(uUnreadable, 106, HEAD_B, 'fleet/pr-106', t0);
    tickDesk(uUnreadable, t0 + 1_000, launches);
    const heldBefore = tickDesk(uUnreadable, t0 + 2_000, launches);
    if (heldBefore.passLaunches.length !== 0 || heldBefore.report.held?.['pr-repair'] !== 1) {
      return simWorldFailure('E1-unreadable-prehold', 'expected held before ledger corruption');
    }
    // Corrupt ledger.json -> repairOwner returns undefined -> repairWaitHeld returns null -> retries as before
    writeFileSync(join(uUnreadable, 'loop-agents', 'fleet-conductor', 'ledger.json'), '{not-valid-json');
    const retryAfter = tickDesk(uUnreadable, t0 + 3_000, launches);
    if (retryAfter.passLaunches.length !== 1 || retryAfter.report.held?.['pr-repair'] !== undefined) {
      return simWorldFailure(
        'E1-unreadable-retries',
        `expected unreadable ledger to retain retry behavior (1 launch, 0 held), got launches=${retryAfter.passLaunches.length} held=${JSON.stringify(retryAfter.report.held)}`,
      );
    }
    ctx.recorder.event('e1-unreadable-ledger', { retried: retryAfter.passLaunches.length });
  } finally {
    rmSync(uUnreadable, { recursive: true, force: true });
  }

  // ── 6. U1: shipped desk ticks exactly 20 times with 1 waiting repair, 1 running repair, and no snapshot ──
  const u1 = join(ctx.universeRoot, 'u1-twenty-ticks');
  try {
    mkdirSync(u1, { recursive: true });
    writeLedger(u1, {
      'LAND-REPAIR-301': {
        id: 'LAND-REPAIR-301',
        status: 'placed',
        repairHead: HEAD_A.slice(0, 12),
        at: new Date(t0).toISOString(),
        title: `PR #301 @ ${HEAD_A.slice(0, 12)} — refused land-repair: running`,
      },
    });
    const launches: LaunchRecord[] = [];
    const waitKey = submitRepair(u1, 302, HEAD_B, 'fleet/pr-302', t0);
    for (let tick = 1; tick <= 20; tick++) {
      const p = tickDesk(u1, t0 + tick * 1_000, launches);
      if (tick === 1) {
        if (p.passLaunches.length !== 1) {
          return simWorldFailure('U1-tick-1-launch', `tick 1: expected 1 launch, got ${p.passLaunches.length}`);
        }
      } else {
        if (p.passLaunches.length !== 0 || p.report.held?.['pr-repair'] !== 1) {
          return simWorldFailure(
            'U1-tick-held',
            `tick ${tick}: expected 0 launches and held['pr-repair']=1, got launches=${p.passLaunches.length} held=${JSON.stringify(p.report.held)}`,
          );
        }
      }
    }
    const waitingJob = liveDeskStore(u1).read(waitKey);
    const runningRow = readLedger(u1).goals['LAND-REPAIR-301'];
    if (
      launches.length !== 1 ||
      waitingJob?.status !== 'queued' ||
      waitingJob.result?.why !== 'repair-wait:{"snapshot":null}' ||
      runningRow?.status !== 'placed' ||
      !kinds.kinds.has('pr-repair')
    ) {
      return simWorldFailure(
        'U1-twenty-ticks-final',
        `expected 1 total launch across 20 ticks, waitingJob=${JSON.stringify(waitingJob)}, runningRow=${JSON.stringify(runningRow)}`,
      );
    }
    ctx.recorder.event('u1-twenty-ticks', { ticks: 20, totalLaunches: launches.length });
  } finally {
    rmSync(u1, { recursive: true, force: true });
  }

  return { ok: true };
  } finally {
    if (oldStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = oldStateDir;
    if (oldStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = oldStateSource;
    if (oldFactsLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = oldFactsLedger;
    if (oldFactsPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY;
    else process.env.RESOURCE_FACTS_POLICY = oldFactsPolicy;
    if (oldPhaseOff === undefined) delete process.env.ELANOUS_PHASE_OFF;
    else process.env.ELANOUS_PHASE_OFF = oldPhaseOff;
    resetResourceFactsCache();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REPAIR-JOB-STARTS-ONCE-PER-ANSWER',
    title: 'A waiting repair job starts again only when the preceding repair ends, the head changes, or a newer snapshot arrives',
    run,
  },
];
