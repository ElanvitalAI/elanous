import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { lookAtSeats, type SeatGoal } from '../../../kit/fleet-conductor/seat-wait.js';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import {
  liveTestSlots,
  measureStageSlots,
  stageSlotsSnapshotPath,
  writeStageSlotsSnapshot,
} from '../../../kit/stage-slots/live.js';
import { liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { fixtureConfigRoot } from './fixture-config-root.js';

const MAIN = 'a'.repeat(40);
const HEAD = (n: number) => String(n).padStart(40, 'b');

function gateHostEvent(host: string, priority: number, fixed: boolean, at: string) {
  const cap = (probe: string) => ({ ok: true, at, last_pass: at, probe, detail: 'passed' });
  return {
    event: 'world-actor' as const,
    at,
    by: 'loop:guardian',
    actor: {
      id: `host:${host}`,
      kind: 'host' as const,
      mode: 'owner' as const,
      registered: true,
      host,
      owner: 'RES',
      meta: {
        health: 'healthy',
        roles: ['gate'],
        tags: ['role:gate', fixed ? 'billing:fixed' : 'billing:spot', 'capability:gate-mirror'],
        priority,
        paid: !fixed,
        paidApproved: true,
        preemptible: !fixed,
        ncpu: 16,
        load1: 0.5,
        loadAt: at,
        memAvailGb: 64,
        diskFreeMb: 100_000,
        readiness: {
          verdict: 'ready',
          at,
          passed: ['base', 'gate_role', 'impl_role', 'unheld', 'disk', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk'],
          failed: [],
        },
        capability: {
          base: cap('probeHostBase'),
          gate_runtime: cap('probeGateRuntime'),
          gate_mirror: cap('probeGateMirror'),
          pty_spawn: cap('probePtySpawn'),
          data_disk: cap('probeHostBase'),
        },
        guardian: { capacity: { cores: 16, memGb: 64, memTotalGb: 64 } },
        ...(!fixed ? { spotProfile: { tailnetIp: null, ramGiB: 64 } } : {}),
      },
    },
  };
}

function handHostEvent(host: string, at: string) {
  const base = gateHostEvent(host, 50, false, at);
  return {
    ...base,
    actor: {
      ...base.actor,
      meta: {
        ...base.actor.meta,
        roles: ['hand'],
        tags: ['role:hand', 'billing:spot', 'capability:gate-mirror'],
      },
    },
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data?: unknown): SimWorldScenarioOutcome =>
    ({ ok: false, reason, diff: JSON.stringify(data ?? reason) });
  const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'fu-recovery-5279-'));
  const ledger = join(root, 'resource-ledger.jsonl');
  const t0 = Date.now();
  const at = new Date(t0).toISOString();

  const gateHosts = ['fixed-g1', 'fixed-g2', 'cloud-g1', 'cloud-g2', 'cloud-g3'];
  const events = [
    gateHostEvent('fixed-g1', 10, true, at),
    gateHostEvent('fixed-g2', 20, true, at),
    gateHostEvent('cloud-g1', 30, false, at),
    gateHostEvent('cloud-g2', 40, false, at),
    gateHostEvent('cloud-g3', 50, false, at),
    handHostEvent('hand-1', at),
    ...[...gateHosts, 'hand-1'].map((host) => ({
      event: 'slot-capacity-policy',
      at,
      writer: 'RES',
      policy: { host, kind: 'host', capacity: 4 },
    })),
  ];
  writeFileSync(ledger, events.map((e) => JSON.stringify(e)).join('\n') + '\n');

  const prevState = process.env.ELANOUS_STATE_DIR;
  const prevLedger = process.env.RESOURCE_FACTS_LEDGER;
  process.env.ELANOUS_STATE_DIR = root;
  const restoreConfig = fixtureConfigRoot(root);
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  resetOpsValuesMemo();
  resetResourceFactsCache();

  try {
    let now = t0;
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    const probe = (host: string) => ({ host, reachable: true, load1: 0.5, ncpu: 16, diskFreeMb: 100_000 });
    const launch = (_job: Job) => process.pid;
    const facts = () => resourceFacts({ ledgerPath: ledger, now: new Date(now), fresh: true });

    for (const spotHost of ['cloud-g1', 'cloud-g2', 'cloud-g3']) {
      const key = 'receipt-probe-' + createHash('sha256').update(spotHost).digest('hex');
      const receiptPath = join(root, `${key}.json`);
      const incarnation = JSON.stringify([undefined, undefined]);
      writeFileSync(receiptPath, JSON.stringify({ key, attempt: 1, rc: 0, head: MAIN, main: MAIN, verdict: 'GREEN', failures: [] }));
      store.write({
        schema: 1,
        key,
        kind: 'receipt-probe',
        by: 'GUARDIAN',
        status: 'done',
        host: spotHost,
        params: { pr: '1', head: MAIN, main: MAIN, incarnation },
        attempt: 1,
        submittedAt: at,
        queuedAt: at,
        startedAt: at,
        updatedAt: at,
        endedAt: at,
        result: { rc: 0, receiptPath },
      });
    }

    // Move all 5 gate hosts to the check pool (share = 100%).
    const set100 = await setOpsValue(
      { key: 'land-train.yaml#system_share_pct', value: 100, by: 'OP', why: 'full share' },
      { stateRoot: root, now: new Date(now) },
    );
    assert.equal(set100.ok, true, set100.error);

    const writeScale = (limit: number, busy: Record<string, 'landing' | 'light'> = {}) => {
      const hosts = (who: 'landing' | 'light') =>
        Object.fromEntries(gateHosts.map((h) => [h, busy[h] === who ? { running: 1, free: 1 } : { running: 0, free: 2 }]));
      const running = Object.values(busy).filter((b) => b === 'landing').length;
      mkdirSync(join(root, 'gate-desk'), { recursive: true });
      writeFileSync(
        join(root, 'gate-desk', 'last-scale.json'),
        JSON.stringify({
          at: new Date(now).toISOString(),
          lanes: [
            { lane: 'cheap-check', queued: 8, running, capRoom: limit - running, hosts: hosts('landing') },
            { lane: 'pregate', queued: 50, running: 0, hosts: hosts('light') },
          ],
        }),
      );
      return hostsFor('pregate', { facts: facts(), probe, nowMs: now }).filter((h) => gateHosts.includes(h));
    };

    // C1a (check-pool.ts#lendSpare): 8 landing checks wait, 4 may run at once, each server has 2 free places.
    // 3 servers were initially kept (6 places), so 1 idle kept server (2 spare places) is lent to light checks -> 3 gate hosts open.
    const openAt4 = writeScale(4);
    if (openAt4.length !== 3) {
      return fail('Fleet seats are free while goals wait: stage-cap', {
        why: 'free places beyond the landing limit were not lent to light checks',
        expectedOpen: 3,
        observedOpen: openAt4.length,
        openAt4,
      });
    }

    // Boundary: when landing can use all 6 places, nothing beyond the 2 un-kept servers is lent; running landing servers are never lent.
    const openAt6 = writeScale(6);
    if (openAt6.length !== 2) {
      return fail('a-place-the-landing-checks-can-use-was-lent', { expectedOpen: 2, openAt6 });
    }
    const landingOn = gateHosts.slice(0, 2);
    const openBusyLanding = writeScale(4, { [landingOn[0]!]: 'landing', [landingOn[1]!]: 'landing' });
    if (openBusyLanding.some((h) => landingOn.includes(h)) || openBusyLanding.length !== 3) {
      return fail('a-server-with-a-landing-check-was-lent', { openBusyLanding, landingOn });
    }

    // C1b (stage-slots/live.ts#keptCount): measureStageSlots counts kept servers in the test stage limit
    // instead of marking them closed ("moved to cheap-check pool") and shrinking liveTestSlots().cap.
    const measured = measureStageSlots({ now, stateRoot: root, ledgerPath: ledger });
    const snapPath = stageSlotsSnapshotPath(root);
    mkdirSync(dirname(snapPath), { recursive: true });
    writeStageSlotsSnapshot(measured.snapshot, snapPath);

    const testStage = measured.snapshot.stages.test as {
      cap: number;
      lane?: { closed: ReadonlyArray<{ host: string; why: string }>; roomAll?: number };
    } | undefined;
    const closedAsMoved = testStage?.lane?.closed.filter((c) => c.why === 'moved to cheap-check pool') ?? null;
    if (!closedAsMoved || closedAsMoved.length > 0) {
      return fail('Fleet seats are free while goals wait: stage-cap', {
        why: 'light stage limit left out kept servers',
        closedAsMoved,
        testStage,
      });
    }
    const testSlots = liveTestSlots({ now, stateRoot: root });
    if (!testSlots || testSlots.cap < 6) {
      return fail('Fleet seats are free while goals wait: stage-cap', {
        why: 'liveTestSlots cap collapsed below kept-server capacity',
        testSlots,
      });
    }

    // U1: Shipped path — switch capRoom to 4 (lent server available), submit pregate-light jobs, and dispatch through liveDispatch.
    // All submitted pregate jobs run on the open servers; none are held waiting on stage-cap while seats are free.
    const openForDispatch = writeScale(4);
    const jobs = [101, 102, 103].map((pr) =>
      submit(store, kinds, { kind: 'pregate-light', by: 'hand-line', params: { pr: String(pr), head: HEAD(pr) } }, now).job,
    );
    const dispatched = liveDispatch(root, now, { launch });
    const runningOnOpen = jobs
      .map((j) => store.read(j.key))
      .filter((j) => j?.status === 'running' && j.host);
    if (runningOnOpen.length !== 3) {
      return fail('Fleet seats are free while goals wait: stage-cap', {
        why: 'pregate jobs remained queued while lent/kept capacity was available',
        openForDispatch,
        dispatched,
        runningOnOpen,
      });
    }

    // Feed the shipped DSP seat-wait check (lookAtSeats + stepForSeats): with 0 waiting goals on stage-cap and free seats,
    // no stage-cap incident is recorded.
    const waitGoals: SeatGoal[] = jobs
      .map((j) => store.read(j.key))
      .filter((j) => j?.status === 'queued')
      .map((j) => ({
        id: j!.key,
        status: 'verified',
        wait: { code: 'stage-cap', why: 'stage-cap', at: new Date(now).toISOString(), since: new Date(t0 - 30 * 60_000).toISOString() },
      }));
    const seatPolicy = { lateMs: 0, settleMs: 1000, restMs: 3600000, idsMax: 2, repairsMax: 2, windowMs: 3600000, gapMs: 60000 };
    const seatCheck = lookAtSeats(waitGoals, 2, null, seatPolicy, new Date(now));
    for (const step of seatCheck.steps) liveDeps(root).stepForSeats!(step, new Date(now));
    const recorded = failures(root).filter((f) => f.line === 'Fleet seats are free while goals wait: stage-cap');
    if (recorded.length > 0) {
      return fail('Fleet seats are free while goals wait: stage-cap', { recorded, seatCheck });
    }

    ctx.recorder.event('fu-recovery-5279.verified', {
      openAt4,
      openAt6,
      closedAsMovedCount: closedAsMoved.length,
      testCap: testSlots.cap,
      runningOnOpen: runningOnOpen.map((j) => j!.host),
    });
    ctx.recorder.event('simkit.metric', {
      tasks: 1,
      completed: 1,
      hints: 0,
      calls: 1,
      costUsd: 0,
      timeMs: 1,
    });
    return { ok: true };
  } finally {
    restoreConfig();
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevState;
    if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
    resetOpsValuesMemo();
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-AA3955E239D43E8B37EA-5279-PROOF',
    title: 'Free landing check places are lent to light checks and their stage cap sees kept servers',
    run,
  },
];
