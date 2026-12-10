/** HOMEOSTASIS-MEASURE-TO-ACTION-1 — the live edges of the stall check (train-manager liveDeps).
 *  Reads: the land ledger (newest landing/landed) · the lane queue file · its flock · the train ledger (newest serve event).
 *  Restart: there is no external drain door for `eln land train serve` (SERVE-UPGRADE-SELF-RESTART drains only from inside the
 *  serve process on a new install) and a launchd kickstart of land-train-serve is forbidden (it loses parked cars, 12-07 12:28).
 *  So the restart is a `train.stall-restart-request` row in the train ledger — an observable request, never a process kill. */
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { landTrainQueuePath, parseQueue } from '../../land-graph/train/queue.js';
import { probeInheritedQueueLockHolder, type QueueLockEvidence } from '../../self-implement/train-no-progress.js';
import type { QueueLockCheck, ServeEventCheck, StallProgress } from './train-stall.js';

const TAIL_BYTES = 6_000_000; // not-policy: ~2 h of the land ledger (12-06: 9.5 MB/day) — the same window as the refusal supervisor

/** The last rows of a jsonl file, newest first · null = the file is missing or unreadable. */
function tailRows(file: string): Record<string, unknown>[] | null {
  if (!existsSync(file)) return null;
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift(); // a cut first line
    const rows: Record<string, unknown>[] = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i]!.trim();
      if (!l) continue;
      try { rows.push(JSON.parse(l) as Record<string, unknown>); } catch { /* an incomplete line */ }
    }
    return rows;
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* closed */ } }
}

export interface TrainStallPaths { ledger: string; trainLedger: string; queue: string; queueLock: string; procRoot?: string }

export function trainStallPaths(stateRoot: string, env: NodeJS.ProcessEnv = process.env): TrainStallPaths {
  const queue = landTrainQueuePath(stateRoot, env);
  return {
    ledger: join(stateRoot, 'land-graph', 'ledger.jsonl'),
    trainLedger: join(stateRoot, 'land-graph', 'train.jsonl'),
    queue,
    // the same lock path `eln land train serve` uses (src/cli/land-train-cli.ts)
    queueLock: env.LAND_TRAIN_QUEUE_LOCK ?? `${queue.replace(/\.[^./]+$/, '')}.queue.lk`,
    ...(env.LAND_TRAIN_PROC_ROOT ? { procRoot: env.LAND_TRAIN_PROC_ROOT } : {}),
  };
}

/** flock -n on the queue lock: free / held / unreadable (no flock binary · spawn error) = null. Owner is not knowable → null. */
function probeQueueLock(path: string): QueueLockCheck | null {
  if (!existsSync(path)) return { path, held: false, owner: null };
  const r = spawnSync('flock', ['-n', path, 'true'], { encoding: 'utf8', timeout: 5_000 });
  if (r.error || r.status === null) return null;
  return { path, held: r.status !== 0, owner: null };
}

export function liveTrainStall(stateRoot: string, paths: TrainStallPaths = trainStallPaths(stateRoot)): {
  lastProgress: StallProgress | null;
  queued: number;
  queueLock: QueueLockCheck | null;
  serve: ServeEventCheck | null;
  lockHolder: QueueLockEvidence;
  stateRoot: string;
} {
  let queued = 0;
  try { queued = existsSync(paths.queue) ? parseQueue(readFileSync(paths.queue, 'utf8')).length : 0; } catch { queued = 0; }
  const land = tailRows(paths.ledger) ?? [];
  const p = land.find((r) => (r.event === 'landing' || r.event === 'landed') && !r.synthetic && typeof r.at === 'string');
  const lastProgress = p ? { at: p.at as string, event: p.event as StallProgress['event'] } : null;
  const train = tailRows(paths.trainLedger);
  const s = train?.find((r) => typeof r.event === 'string' && (r.event as string).startsWith('train.') && typeof r.at === 'string');
  const servePid = s && typeof s.pid === 'number' && Number.isInteger(s.pid) && s.pid > 0 ? s.pid : null;
  const serve: ServeEventCheck | null = s
    ? {
        at: s.at as string,
        event: s.event as string,
        inFlight: s.event !== 'train.serve-done' && s.event !== 'train.serve-crash',
        ...(servePid !== null ? { pid: servePid } : {}),
      }
    : null;
  const flock = probeQueueLock(paths.queueLock);
  const lockHolder = probeInheritedQueueLockHolder({
    lockPath: paths.queueLock,
    servePid,
    ...(paths.procRoot ? { procRoot: paths.procRoot } : {}),
  });
  const held = Boolean(flock?.held) || lockHolder.held;
  const owner = lockHolder.holderPid !== null
    ? `pid:${lockHolder.holderPid}${lockHolder.inheritedFromPid !== null ? `<-serve:${lockHolder.inheritedFromPid}` : ''}`
    : flock?.owner ?? null;
  const queueLock: QueueLockCheck | null = flock === null && !lockHolder.held ? null : { path: paths.queueLock, held, owner };
  return { lastProgress, queued, queueLock, serve, lockHolder, stateRoot };
}

/** The restart door: one request row in the train ledger. Returns null — no progress is claimed until a landing row shows it. */
export function requestTrainRestart(stateRoot: string, now: Date, paths: TrainStallPaths = trainStallPaths(stateRoot)): null {
  mkdirSync(dirname(paths.trainLedger), { recursive: true });
  appendFileSync(paths.trainLedger, JSON.stringify({ at: now.toISOString(), event: 'train.stall-restart-request', by: 'TRAIN-MANAGER',
    why: 'no landing progress for stall_min with cars queued · no drain door — request only (kickstart forbidden)' }) + '\n');
  return null;
}
