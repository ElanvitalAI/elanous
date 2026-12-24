import { readFileSync } from 'node:fs';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { loadOverlapPolicy } from '../../kit/feature-overlap/index.js';
import { psProcessStartMs } from '../../process/ps-start.js';
import { hotSplit, trainOverlapTick, type TrainSnapshot } from './train-overlap.js';
import { foldHotSplitLedger } from './hot-split.js';
import { overlapPaths } from './train-overlap-process.js';

const [jobPath, root] = process.argv.slice(2);
if (!jobPath || !root) throw new Error('train overlap worker needs job and state root');
const job = JSON.parse(readFileSync(jobPath, 'utf8')) as { id: string; at: number; nowMs: number; fingerprint: string; snapshot: TrainSnapshot };
const p = overlapPaths(root);
writeJsonAtomic(p.owner, { id: job.id, pid: process.pid, started: new Date(psProcessStartMs(process.pid) ?? Date.now()).toISOString() });
const lines: string[] = [];
const policy = loadOverlapPolicy();
try {
  const s = job.snapshot;
  const r = await trainOverlapTick({ stateRoot: root, nowMs: job.nowMs, policy, openPrs: s.openPrs, complete: s.complete,
    gitSnapshot: s.gitSnapshot, ...(policy.workerTimeoutMs ? { budgetMs: policy.workerTimeoutMs - policy.gitTimeoutMs } : {}), ...(s.repo ? { repo: s.repo } : {}) }, line => lines.push(line));
  if (!r) throw new Error('map incomplete or unavailable');
  if (policy.hotFileSplit.foldBytes && foldHotSplitLedger(root, policy.hotFileSplit.foldBytes)) lines.push('Hot split ledger folded');
  hotSplit(root, policy, r.map, r.version, job.nowMs);
  writeJsonAtomic(p.result, { id: job.id, at: Date.now(), fingerprint: job.fingerprint, map: r.map, version: r.version, unmeasured: r.unmeasured, lines });
} catch (error) {
  hotSplit(root, policy, error instanceof Error ? error : new Error(String(error)), null, job.nowMs);
  writeJsonAtomic(p.result, { id: job.id, at: Date.now(), fingerprint: job.fingerprint, error: String(error), lines });
}
