// Detached train overlap work. The tick lock serializes launch/reap across manager processes;
// the child publishes its owner before doing work and atomically publishes its result.
import { mkdirSync, unlinkSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { acquireTickLock } from '../../kit/tick-lock/index.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { tickAlive, stopTick } from '../../loops/tick-process.js';
import type { TrainSnapshot } from './train-overlap.js';
import type { OverlapMap } from '../../kit/feature-overlap/index.js';

export type Request = { think: boolean; fp: Record<string, string>; thoughtAt: string | null };
type Job = { id: string; at: number; nowMs: number; fingerprint: string; snapshot: TrainSnapshot };
type Owner = { id: string; pid: number; started: string };
type Result = { id: string; at: number; fingerprint: string; map?: OverlapMap; version?: string | null; unmeasured?: string[]; error?: string; lines?: string[] };
const fingerprint = (fp: Record<string, string>) => createHash('sha256').update(JSON.stringify(Object.entries(fp).sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
export const overlapPaths = (root: string) => {
  const home = join(root, 'loop-agents', 'train-manager');
  return { home, job: join(home, 'overlap-job.json'), owner: join(home, 'overlap-owner.json'), result: join(home, 'overlap-result.json') };
};

export async function pollTrainOverlap(root: string, snapshot: TrainSnapshot | null, nowMs: number, request: Request,
  maxAgeMs: number, report: (line: string) => void, workerBin = join(import.meta.dir, 'train-overlap-worker.ts'), workerTimeoutMs = maxAgeMs): Promise<Result | null> {
  const p = overlapPaths(root); mkdirSync(p.home, { recursive: true });
  const lock = acquireTickLock(p.home, new Date(), { fileName: 'overlap-launch.lock' });
  if (lock.held) { report('Train overlap launch busy'); return null; }
  try {
    const now = Date.now(); const fp = fingerprint(request.fp);
    let job = readJson<Job>(p.job); const owner = readJson<Owner>(p.owner); let result = readJson<Result>(p.result);
    const superseded = !!job && result?.id !== job.id;
    if (job) {
      const own = owner?.id === job.id ? owner : null;
      const running = own ? tickAlive(own.pid, own.started) : now - job.at < workerTimeoutMs;
      if (running && now - job.at >= workerTimeoutMs && own) {
        report('Train overlap child timed out: ' + stopTick(own.pid, own.started));
        return null;
      }
      if (!running) {
        if (result?.id !== job.id) {
          report('Train overlap child died without a result');
          result = { id: job.id, at: now, fingerprint: job.fingerprint, error: 'child died without a result' };
          writeJsonAtomic(p.result, result);
        }
        try { unlinkSync(p.job); } catch { /* absent */ }
        job = null;
      }
    }
    // Open pull requests change while a map is computed, so its inputs are rarely today's. Its age decides whether it is used; its inputs, whether a new one starts.
    const usable = !!result && !superseded && now - result.at >= 0 && now - result.at <= maxAgeMs;
    const fresh = usable && result!.fingerprint === fp;
    if (result?.error && (!job || result.id === job.id)) report('Train overlap failed: ' + result.error);
    else if (result && !usable) report('Train overlap map stale');
    const newResult = result && usable && !result.error && !!result.map && (!request.thoughtAt || result.at > Date.parse(request.thoughtAt));
    const act = result && usable && !result.error && result.map && (!request.think || newResult) ? result : null;
    for (const line of act?.lines ?? []) report(line);
    if (act && fresh) return act;
    // An expired or failed result must be recomputed even when the sense heartbeat has not fired.
    if (!job && (request.think || !fresh || !!result?.error)) {
      if (!snapshot) { report('Train overlap refused: PR snapshot unavailable'); return act; }
      const next: Job = { id: randomUUID(), at: now, nowMs, fingerprint: fp, snapshot };
      writeJsonAtomic(p.job, next);
      try {
        const child = spawnElanous([p.job, root], { stateDir: root, bin: workerBin, detached: true, stdio: 'ignore' });
        await once(child, 'spawn'); child.unref();
        report('Train overlap child started');
      } catch (error) {
        try { unlinkSync(p.job); } catch { /* absent */ }
        report('Train overlap child spawn failed: ' + String(error));
      }
    } else if (job) report('Train overlap child running');
    return act;
  } finally { lock.release(); }
}
