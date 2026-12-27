import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

function makeHost(baseDir: string, startIso: string, runDurations: ReadonlyMap<string, number>) {
  const root = mkdtempSync(join(baseDir, 'cos-slot-'));
  const db = openTriggerRegistry(root);
  let now = new Date(startIso);
  let pid = 1000;
  const dead = new Set<number>();
  const active = new Map<string, { pid: number; endAtMs: number }>();
  const deps = tickDeps({
    now: () => now,
    hqGate: null,
    postCard: async () => 'sent',
    launcher: {
      root: repo,
      timeouts: loadRunTimeoutPolicy(),
      load: () => ({ load1: 90, ncpu: 18 }),
      alive: (p: number) => !dead.has(p),
      stop: () => 'stopped',
      async start(row) {
        const nextPid = ++pid;
        const durationMin = runDurations.get(row.graphId) ?? 999;
        active.set(row.graphId, { pid: nextPid, endAtMs: now.getTime() + durationMin * 60_000 });
        return { pid: nextPid, pidStartedAt: now.toISOString() };
      },
    },
  }, repo, root);
  deps.vars.seatState = root;
  deps.tickShort = undefined;

  const end = (graphId: string) => {
    const pids = db.query('SELECT pid FROM tick_groups WHERE graph = ?').all(graphId) as { pid: number }[];
    for (const { pid: p } of pids) dead.add(p);
    active.delete(graphId);
  };

  const later = (min: number) => {
    now = new Date(now.getTime() + min * 60_000);
    for (const [graphId, entry] of [...active.entries()]) {
      if (now.getTime() >= entry.endAtMs) {
        dead.add(entry.pid);
        active.delete(graphId);
      }
    }
  };

  const fire = async (graphId: string, file: string) => {
    registerTrigger(db, { ...readTriggerDecl(file, repo), graphId }, { now, packageRoot: repo });
    setTriggerStage(db, graphId, 'live', now);
    requestFire(db, graphId, now);
    return tickTriggers(db, deps, { only: graphId });
  };

  return { db, deps, end, later, fire, getNow: () => now };
}

async function runCosKeepsItsRound(ctx: SimWorldScenarioContext) {
  const auditOutcome = await runAuditDoesNotBlockMeter(ctx);
  if (!auditOutcome.ok) return auditOutcome;
  const durations = new Map<string, number>([
    ['op-ceo-tick', 3],
    ['steward-mail', 1],
  ]);

  // C1 & E1: COS runs every round while ordinary queue is full, and CEO tick goes first on overlap.
  const h = makeHost(ctx.universeRoot, '2026-12-23T00:00:00Z', durations);
  try {
    const ordinaryFile = 'graphs/triggers/pr-triage.yaml';
    let ordinaryHeld = 0;
    while ((await h.fire(`ordinary-${ordinaryHeld}`, ordinaryFile)).some(e => e.event === 'launched')) {
      ordinaryHeld++;
    }

    const round1 = await h.fire('steward-mail', 'graphs/triggers/steward-mail.yaml');
    const round1Launched = round1.some(e => e.event === 'launched');
    ctx.recorder.event('cos.c1.round1', { ordinaryHeld, round1Launched });
    if (!round1Launched) {
      return simWorldFailure(`C1 failed: steward-mail did not launch while ordinary queue was full: ${JSON.stringify(round1)}`);
    }

    // E1: While steward-mail holds the op slot, op-ceo-tick cannot start and records its ask.
    const ceoOverlap = await h.fire('op-ceo-tick', 'graphs/triggers/op-ceo-tick.yaml');
    const ceoOverlapLaunched = ceoOverlap.some(e => e.event === 'launched');
    ctx.recorder.event('cos.e1.ceo-overlap', { ceoOverlapLaunched });
    if (ceoOverlapLaunched) {
      return simWorldFailure('E1 failed: op-ceo-tick launched while steward-mail still held the single op slot');
    }

    h.end('steward-mail');
    h.later(1);
    const cosYield = await h.fire('steward-mail', 'graphs/triggers/steward-mail.yaml');
    const yieldDetails = cosYield.filter(e => e.event === 'deferred').map(e => e.detail).join('; ');
    ctx.recorder.event('cos.e1.cos-yields', { yieldDetails });
    if (!yieldDetails.includes('op_share: op-ceo-tick goes first')) {
      return simWorldFailure(`E1 failed: steward-mail did not yield to op-ceo-tick (details=${yieldDetails})`);
    }

    h.later(1);
    const ceoAfterYield = await h.fire('op-ceo-tick', 'graphs/triggers/op-ceo-tick.yaml');
    const ceoLaunched = ceoAfterYield.some(e => e.event === 'launched');
    ctx.recorder.event('cos.e1.ceo-after-yield', { ceoLaunched });
    if (!ceoLaunched) {
      return simWorldFailure(`E1 failed: op-ceo-tick did not launch after steward-mail yielded: ${JSON.stringify(ceoAfterYield)}`);
    }

    h.end('op-ceo-tick');
    h.later(6);
    const round2 = await h.fire('steward-mail', 'graphs/triggers/steward-mail.yaml');
    const round2Launched = round2.some(e => e.event === 'launched');
    ctx.recorder.event('cos.c1.round2', { round2Launched });
    if (!round2Launched) {
      return simWorldFailure(`C1 failed: steward-mail did not launch on its next round: ${JSON.stringify(round2)}`);
    }
  } finally {
    h.db.close();
  }

  // U1: Start counts of both ticks over 3 hours after install while ordinary queue stays saturated.
  const u = makeHost(ctx.universeRoot, '2026-12-23T00:00:00Z', durations);
  try {
    const ordinaryFile = 'graphs/triggers/pr-triage.yaml';
    for (let i = 0; i < 8; i++) {
      registerTrigger(u.db, { ...readTriggerDecl(ordinaryFile, repo), graphId: `ordinary-${i}` }, { now: u.getNow(), packageRoot: repo });
      setTriggerStage(u.db, `ordinary-${i}`, 'live', u.getNow());
    }
    registerTrigger(u.db, readTriggerDecl('graphs/triggers/op-ceo-tick.yaml', repo), { now: u.getNow(), packageRoot: repo });
    setTriggerStage(u.db, 'op-ceo-tick', 'live', u.getNow());
    registerTrigger(u.db, readTriggerDecl('graphs/triggers/steward-mail.yaml', repo), { now: u.getNow(), packageRoot: repo });
    setTriggerStage(u.db, 'steward-mail', 'live', u.getNow());

    const starts = new Map<string, number>();
    for (let min = 0; min < 180; min++) {
      const events = await tickTriggers(u.db, u.deps);
      for (const e of events) {
        if (e.event === 'launched') {
          starts.set(e.graphId, (starts.get(e.graphId) ?? 0) + 1);
        }
      }
      u.later(1);
    }
    const ceoStarts = starts.get('op-ceo-tick') ?? 0;
    const cosStarts = starts.get('steward-mail') ?? 0;
    ctx.recorder.event('cos.u1.three-hours', { ceoStarts, cosStarts });
    if (ceoStarts < 12) {
      return simWorldFailure(`U1 failed: expected op-ceo-tick >= 12 starts in 3 hours, got ${ceoStarts}`);
    }
    if (cosStarts < 20) {
      return simWorldFailure(`U1 failed: expected steward-mail >= 20 starts in 3 hours, got ${cosStarts}`);
    }
  } finally {
    u.db.close();
  }

  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-RAIL-START-OWN-SLOT-PROOF',
    title: 'COS keeps its round in the CEO tick slot and yields when both overlap',
    run: runCosKeepsItsRound,
  },
];

function makeAuditHost(baseDir: string, startIso: string, runDurations: ReadonlyMap<string, number>) {
  const root = mkdtempSync(join(baseDir, 'audit-slot-'));
  const db = openTriggerRegistry(root);
  let now = new Date(startIso);
  let pid = 2000;
  const dead = new Set<number>();
  const stoppedPids = new Set<number>();
  const launchedPids = new Map<string, number[]>();
  const active = new Map<string, { pid: number; endAtMs: number }>();
  const deps = tickDeps({
    now: () => now,
    hqGate: null,
    postCard: async () => 'sent',
    launcher: {
      root: repo,
      timeouts: loadRunTimeoutPolicy(),
      load: () => ({ load1: 90, ncpu: 18 }),
      alive: (p: number) => !dead.has(p),
      stop: (p: number) => {
        dead.add(p);
        stoppedPids.add(p);
        for (const [graphId, entry] of active.entries()) {
          if (entry.pid === p) active.delete(graphId);
        }
        return 'stopped';
      },
      async start(row) {
        const nextPid = ++pid;
        const durationMin = runDurations.get(row.graphId) ?? 999;
        active.set(row.graphId, { pid: nextPid, endAtMs: now.getTime() + durationMin * 60_000 });
        const list = launchedPids.get(row.graphId) ?? [];
        list.push(nextPid);
        launchedPids.set(row.graphId, list);
        return { pid: nextPid, pidStartedAt: now.toISOString() };
      },
    },
  }, repo, root);
  deps.vars.seatState = root;
  deps.tickShort = undefined;

  const later = (min: number) => {
    now = new Date(now.getTime() + min * 60_000);
    for (const [graphId, entry] of [...active.entries()]) {
      if (now.getTime() >= entry.endAtMs) {
        dead.add(entry.pid);
        active.delete(graphId);
      }
    }
  };

  return {
    db,
    deps,
    later,
    getNow: () => now,
    isActive: (graphId: string) => active.has(graphId),
    isAlive: (p: number) => !dead.has(p),
    stoppedPids,
    launchedPids,
  };
}

async function runAuditDoesNotBlockMeter(ctx: SimWorldScenarioContext) {
  // C1 & U1: While op-landing-auditor runs for 12 minutes, stage-meter still launches every 5 minutes and gaps stay <= 10 minutes over 1 hour.
  const h = makeAuditHost(
    ctx.universeRoot,
    '2026-12-23T00:00:00Z',
    new Map<string, number>([
      ['op-landing-auditor', 12],
      ['stage-meter', 1],
    ]),
  );
  try {
    registerTrigger(h.db, readTriggerDecl('graphs/triggers/op-landing-auditor.yaml', repo), { now: h.getNow(), packageRoot: repo });
    setTriggerStage(h.db, 'op-landing-auditor', 'live', h.getNow());
    registerTrigger(h.db, readTriggerDecl('graphs/triggers/stage-meter.yaml', repo), { now: h.getNow(), packageRoot: repo });
    setTriggerStage(h.db, 'stage-meter', 'live', h.getNow());
    requestFire(h.db, 'op-landing-auditor', h.getNow());

    const meter = 'stage-meter';
    const meterLaunchMins: number[] = [];
    let meterLaunchesDuringAudit = 0;
    for (let min = 0; min < 60; min++) {
      const events = await tickTriggers(h.db, h.deps);
      for (const e of events) {
        if (e.event === 'launched' && e.graphId === meter) {
          meterLaunchMins.push(min);
          if (h.isActive('op-landing-auditor')) {
            meterLaunchesDuringAudit++;
          }
        }
      }
      h.later(1);
    }

    let maxGapMin = meterLaunchMins.length === 0 ? 60 : meterLaunchMins[0]!;
    for (let i = 1; i < meterLaunchMins.length; i++) {
      const gap = meterLaunchMins[i]! - meterLaunchMins[i - 1]!;
      if (gap > maxGapMin) maxGapMin = gap;
    }
    if (meterLaunchMins.length > 0) {
      const tailGap = 60 - meterLaunchMins[meterLaunchMins.length - 1]!;
      if (tailGap > maxGapMin) maxGapMin = tailGap;
    }

    ctx.recorder.event('audit.c1.one-hour', { meterLaunchMins, meterLaunchesDuringAudit, maxGapMin });
    if (meterLaunchesDuringAudit < 1) {
      return simWorldFailure(`U1/C1 failed: expected >= 1 stage-meter launch while op-landing-auditor was running, observed ${meterLaunchesDuringAudit} (launches=${JSON.stringify(meterLaunchMins)})`);
    }
    if (maxGapMin > 10) {
      return simWorldFailure(`C1 failed: expected stage-meter launch gap <= 10 min over 1 hour, observed ${maxGapMin} min (launches=${JSON.stringify(meterLaunchMins)})`);
    }
  } finally {
    h.db.close();
  }

  // E1: A >300-second stage-meter run is stopped on its own timeout without stopping op-landing-auditor.
  const e = makeAuditHost(
    ctx.universeRoot,
    '2026-12-23T00:00:00Z',
    new Map<string, number>([
      ['op-landing-auditor', 12],
      ['stage-meter', 10],
    ]),
  );
  try {
    registerTrigger(e.db, readTriggerDecl('graphs/triggers/op-landing-auditor.yaml', repo), { now: e.getNow(), packageRoot: repo });
    setTriggerStage(e.db, 'op-landing-auditor', 'live', e.getNow());
    registerTrigger(e.db, readTriggerDecl('graphs/triggers/stage-meter.yaml', repo), { now: e.getNow(), packageRoot: repo });
    setTriggerStage(e.db, 'stage-meter', 'live', e.getNow());
    requestFire(e.db, 'op-landing-auditor', e.getNow());
    requestFire(e.db, 'stage-meter', e.getNow());

    for (let min = 0; min <= 7; min++) {
      await tickTriggers(e.db, e.deps);
      e.later(1);
    }

    const meterPid = e.launchedPids.get('stage-meter')?.[0];
    const auditPid = e.launchedPids.get('op-landing-auditor')?.[0];
    ctx.recorder.event('audit.e1.meter-timeout', {
      meterPid,
      auditPid,
      stoppedPids: [...e.stoppedPids],
    });

    if (meterPid === undefined) {
      return simWorldFailure('E1 failed: expected stage-meter to launch at start, observed no launch');
    }
    if (auditPid === undefined) {
      return simWorldFailure('E1 failed: expected op-landing-auditor to launch at start, observed no launch');
    }
    if (!e.stoppedPids.has(meterPid)) {
      return simWorldFailure(`E1 failed: expected >300s stage-meter run (pid ${meterPid}) to be stopped within 8 minutes, observed stoppedPids=${JSON.stringify([...e.stoppedPids])}`);
    }
    if (e.stoppedPids.has(auditPid) || !e.isAlive(auditPid)) {
      return simWorldFailure(`E1 failed: expected op-landing-auditor (pid ${auditPid}) to keep running when stage-meter timed out, observed stoppedPids=${JSON.stringify([...e.stoppedPids])}`);
    }
  } finally {
    e.db.close();
  }

  return { ok: true } as const;
}
