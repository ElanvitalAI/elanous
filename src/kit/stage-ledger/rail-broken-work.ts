import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isInfraOutcome, stepWasKilled, type Job } from '../gate-desk/index.js';
import { projectHandLedger } from '../hand-ledger/index.js';
import { readResourceLedgerKinds } from '../../resource-ledger/kind-reader.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { appendStage } from './index.js';
import { RAIL_STAGE } from './rail.js';

export interface RunningGateDeskJobRecord {
  readonly key: string;
  readonly kind: string;
  readonly host: string;
  readonly startedAt: string | null;
}

export interface RunningHandTurnRecord {
  readonly sessionId: string;
  readonly turnId: string;
  readonly hand: string;
  readonly host: string;
  readonly startedAt: string;
}

export interface InstallWorkSnapshot {
  readonly at: string;
  readonly deskDispatchAt: string | null;
  readonly runningJobs: readonly RunningGateDeskJobRecord[];
  readonly runningHandTurns: readonly RunningHandTurnRecord[];
  readonly jobsReadError?: boolean;
  readonly handTurnsReadError?: boolean;
}

export interface HostInstallWindow {
  readonly host: string;
  readonly answered: boolean;
  readonly switchAt: string | null;
}

export interface HostBrokenWork {
  readonly host: string;
  readonly status: 'measured' | 'unknown';
  readonly switchAt: string | null;
  readonly nextHeartbeatAt: string | null;
  readonly cut: number | null;
  readonly jobsCut: number | null;
  readonly handTurnsCut: number | null;
  readonly killedHands: readonly string[];
  readonly killedJobs: readonly string[];
}

export interface InstallBrokenWork {
  readonly requestId: string;
  readonly beforeAt: string;
  readonly afterAt: string;
  readonly deskDispatchBeforeAt: string | null;
  readonly deskDispatchAfterAt: string | null;
  readonly cut: number | null;
  readonly unknown: number;
  readonly killedHands: readonly string[];
  readonly killedJobs: readonly string[];
  readonly byHost: readonly HostBrokenWork[];
}

function readDeskDispatchAt(stateRoot: string): string | null {
  const path = join(stateRoot, 'gate-desk', 'last-dispatch.json');
  if (!existsSync(path)) return null;
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8')) as { at?: unknown };
    return typeof doc?.at === 'string' && Number.isFinite(Date.parse(doc.at)) ? doc.at : null;
  } catch {
    return null;
  }
}

function readGateDeskJobs(stateRoot: string): { jobs: Job[]; error: boolean } {
  const dir = join(stateRoot, 'gate-desk', 'jobs');
  if (!existsSync(dir)) return { jobs: [], error: false };
  try {
    const out: Job[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      out.push(JSON.parse(readFileSync(join(dir, name), 'utf8')) as Job);
    }
    return { jobs: out, error: false };
  } catch {
    return { jobs: [], error: true };
  }
}

function readHandLedgerProjection(stateRoot: string): { proj: ReturnType<typeof projectHandLedger> | null; error: boolean } {
  const path = resourceLedgerPath(stateRoot);
  if (!existsSync(path)) return { proj: projectHandLedger([]), error: false };
  try {
    const events = readResourceLedgerKinds(['hand-event'], path);
    return { proj: projectHandLedger(events), error: false };
  } catch {
    return { proj: null, error: true };
  }
}

/** Capture running gate-desk jobs, running hand turns (with host and start time), and desk dispatch time. */
export function captureInstallWorkSnapshot(stateRoot: string, localHost: string, now: Date = new Date()): InstallWorkSnapshot {
  const deskDispatchAt = readDeskDispatchAt(stateRoot);
  const { jobs, error: jobsReadError } = readGateDeskJobs(stateRoot);
  const runningJobs: RunningGateDeskJobRecord[] = jobs
    .filter(j => j.status === 'running')
    .map(j => ({
      key: j.key,
      kind: j.kind,
      host: j.host ?? j.runner?.host ?? localHost,
      startedAt: j.startedAt ?? j.queuedAt ?? null,
    }));

  const { proj, error: handTurnsReadError } = readHandLedgerProjection(stateRoot);
  const runningHandTurns: RunningHandTurnRecord[] = [];
  if (proj) {
    for (const s of Object.values(proj.sessions)) {
      for (const t of Object.values(s.turns)) {
        if (t.state !== 'running') continue;
        runningHandTurns.push({
          sessionId: s.sessionId,
          turnId: t.turnId,
          hand: s.hand,
          host: s.host || localHost,
          startedAt: t.startedAt,
        });
      }
    }
  }

  return {
    at: now.toISOString(),
    deskDispatchAt,
    runningJobs,
    runningHandTurns,
    ...(jobsReadError ? { jobsReadError: true } : {}),
    ...(handTurnsReadError ? { handTurnsReadError: true } : {}),
  };
}

/** Persist a before-or-after install work snapshot into the rail stage ledger. */
export function recordInstallWorkSnapshot(
  stateRoot: string,
  req: { requestId: string; phase: 'before' | 'after'; kind: string; actor: string; host: string },
  snapshot: InstallWorkSnapshot,
): boolean {
  return appendStage(stateRoot, {
    stage: RAIL_STAGE,
    id: `work-${req.phase}-${req.requestId}`,
    phase: 'event',
    at: snapshot.at,
    actor: req.actor || 'STAGE-LEDGER',
    reason: `running work ${req.phase} install`,
    path: req.kind,
    subject: req.host,
    meta: { installWork: { requestId: req.requestId, phase: req.phase, ...snapshot } },
  });
}

/** Find the earliest host heartbeat timestamp at or after that host's build switch. */
export function findNextHeartbeatAt(stateRoot: string, host: string, switchAtMs: number): string | null {
  const candidates: number[] = [];

  const rlPath = resourceLedgerPath(stateRoot);
  if (existsSync(rlPath)) {
    try {
      for (const ev of readResourceLedgerKinds(['host-readiness-heartbeat'], rlPath)) {
        if (ev.heartbeat.host !== host) continue;
        const ms = Date.parse(ev.heartbeat.at);
        if (Number.isFinite(ms) && ms >= switchAtMs) candidates.push(ms);
      }
    } catch { /* unreadable resource ledger is handled by snapshot error */ }
  }

  const nexusHostPath = join(stateRoot, 'nexus', 'host-registry.json');
  if (existsSync(nexusHostPath)) {
    try {
      const doc = JSON.parse(readFileSync(nexusHostPath, 'utf8')) as { hosts?: Record<string, { lastHeartbeatMs?: unknown }> };
      const ms = doc?.hosts?.[host]?.lastHeartbeatMs;
      if (typeof ms === 'number' && Number.isFinite(ms) && ms >= switchAtMs) candidates.push(ms);
    } catch { /* ignore */ }
  }

  const resHostPath = join(stateRoot, 'resource-ledger', 'host-registry.json');
  if (existsSync(resHostPath)) {
    try {
      const doc = JSON.parse(readFileSync(resHostPath, 'utf8')) as { hosts?: Record<string, { lastHeartbeatAt?: unknown }> };
      const raw = doc?.hosts?.[host]?.lastHeartbeatAt;
      const ms = typeof raw === 'string' ? Date.parse(raw) : NaN;
      if (Number.isFinite(ms) && ms >= switchAtMs) candidates.push(ms);
    } catch { /* ignore */ }
  }

  if (!candidates.length) return null;
  return new Date(Math.min(...candidates)).toISOString();
}

function jobEndedAbnormally(job: Job): boolean {
  if (job.status === 'lost' || job.status === 'cancelled') return true;
  if (job.status === 'failed') return stepWasKilled({ exit: job.result?.rc }) || isInfraOutcome(job);
  return false;
}

/**
 * Compare before-and-after install records per host.
 * Counts jobs and hand turns that ended between that host's build switch and next heartbeat without a normal end.
 * Nonresponding hosts or unreadable stores are reported as unknown (cut: null), never zero.
 */
export function compareInstallWork(
  stateRoot: string,
  requestId: string,
  before: InstallWorkSnapshot,
  after: InstallWorkSnapshot,
  windows: readonly HostInstallWindow[],
): InstallBrokenWork {
  const { jobs: afterJobs, error: afterJobsErr } = readGateDeskJobs(stateRoot);
  const afterJobsByKey = new Map(afterJobs.map(j => [j.key, j]));
  const { proj: afterProj, error: afterTurnsErr } = readHandLedgerProjection(stateRoot);

  const jobsUnreadable = Boolean(before.jobsReadError || after.jobsReadError || afterJobsErr);
  const turnsUnreadable = Boolean(before.handTurnsReadError || after.handTurnsReadError || afterTurnsErr);
  const afterMs = Date.parse(after.at);

  const byHost: HostBrokenWork[] = windows.map((w): HostBrokenWork => {
    if (!w.answered || !w.switchAt || jobsUnreadable || turnsUnreadable) {
      return {
        host: w.host,
        status: 'unknown',
        switchAt: w.switchAt,
        nextHeartbeatAt: null,
        cut: null,
        jobsCut: null,
        handTurnsCut: null,
        killedHands: [],
        killedJobs: [],
      };
    }

    const switchMs = Date.parse(w.switchAt);
    if (!Number.isFinite(switchMs)) {
      return {
        host: w.host,
        status: 'unknown',
        switchAt: w.switchAt,
        nextHeartbeatAt: null,
        cut: null,
        jobsCut: null,
        handTurnsCut: null,
        killedHands: [],
        killedJobs: [],
      };
    }

    const nextHeartbeatAt = findNextHeartbeatAt(stateRoot, w.host, switchMs);
    const hbMs = nextHeartbeatAt ? Date.parse(nextHeartbeatAt) : NaN;
    const windowEndMs = Number.isFinite(hbMs) ? hbMs : afterMs;

    const killedHands: string[] = [];
    for (const turn of before.runningHandTurns) {
      if (turn.host !== w.host) continue;
      const afterTurn = afterProj?.sessions[turn.sessionId]?.turns[turn.turnId];
      if (!afterTurn || afterTurn.state === 'running' || afterTurn.state === 'completed') continue;
      const endedMs = Date.parse(afterTurn.receipt?.at ?? '');
      if (Number.isFinite(endedMs) && endedMs >= switchMs && endedMs <= windowEndMs) {
        killedHands.push(turn.hand);
      }
    }

    const killedJobs: string[] = [];
    for (const job of before.runningJobs) {
      if (job.host !== w.host) continue;
      const afterJob = afterJobsByKey.get(job.key);
      if (!afterJob || !jobEndedAbnormally(afterJob)) continue;
      const endedMs = Date.parse(afterJob.endedAt ?? afterJob.updatedAt ?? '');
      if (Number.isFinite(endedMs) && endedMs >= switchMs && endedMs <= windowEndMs) {
        killedJobs.push(job.key);
      }
    }

    const handTurnsCut = killedHands.length;
    const jobsCut = killedJobs.length;
    return {
      host: w.host,
      status: 'measured',
      switchAt: w.switchAt,
      nextHeartbeatAt,
      cut: handTurnsCut + jobsCut,
      jobsCut,
      handTurnsCut,
      killedHands,
      killedJobs,
    };
  });

  const unknown = byHost.filter(h => h.status === 'unknown').length;
  const measured = byHost.filter(h => h.status === 'measured');
  const cut = measured.length > 0 ? measured.reduce((sum, h) => sum + (h.cut ?? 0), 0) : null;
  const killedHands = [...new Set(measured.flatMap(h => h.killedHands))];
  const killedJobs = [...new Set(measured.flatMap(h => h.killedJobs))];

  return {
    requestId,
    beforeAt: before.at,
    afterAt: after.at,
    deskDispatchBeforeAt: before.deskDispatchAt,
    deskDispatchAfterAt: after.deskDispatchAt,
    cut,
    unknown,
    killedHands,
    killedJobs,
    byHost,
  };
}
