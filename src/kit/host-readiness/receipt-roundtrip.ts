// GUARDIAN owns this readiness measurement. No pregate slot is handed to an unproven spot.
// Observation: desk job/receipt/events. Decision: bounded YAML freshness + current incarnation.
// Recovery: hold the spot, retry the probe; preserve transport diagnostics for GUARDIAN.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { HostFact } from '../resource-facts/types.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import type { Job, RoomHost } from '../gate-desk/index.js';
import { liveDeskStore, liveLaunch, runJobOnce, type RunJobOnceOpts } from '../gate-desk/live.js';
import { fileURLToPath } from 'node:url';

export function receiptProbePolicy() {
  const p = parse(readFileSync(new URL('../../../graphs/policies/pregate-light.yaml', import.meta.url), 'utf8')).receipt_probe;
  const seconds = (v: unknown) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw Error('Invalid receipt probe policy');
    return Math.max(1, Math.min(3600, Math.floor(v))) * 1000;
  };
  return { age: seconds(p.max_age_seconds), timeout: seconds(p.timeout_seconds), retry: seconds(p.retry_seconds), read: seconds(p.read_seconds) };
}

/** The probe came back GREEN, and its receipt is the one of this attempt. */
function provenGreen(job: Job | null): boolean {
  if (job?.status !== 'done' || job.result?.rc !== 0) return false;
  try {
    const receipt = JSON.parse(readFileSync(job.result.receiptPath!, 'utf8'));
    return receipt.key === job.key && receipt.attempt === job.attempt && receipt.rc === 0
      && receipt.head === job.params.head && receipt.main === job.params.main
      && receipt.verdict === 'GREEN' && Array.isArray(receipt.failures) && receipt.failures.length === 0;
  } catch { return false; }
}

// SPOT-PROOF-KEPT (12-23): a desk pass carries the time it began. A probe that came back during the pass is newer than that, and counted as no
// answer: it was asked again at once, 101 times in ten minutes for 19 spots, and every spot was «still being asked» whenever checks were handed out.
// An answer from after the pass began is the newest there is. And a spot whose last proof was GREEN keeps its seats while the next proof runs.
export function spotReceiptReady(root: string, host: HostFact, now: number, opts: RunJobOnceOpts & { start?(job: Job): unknown; clock?: () => number } = {}, head?: string): boolean {
  const p = receiptProbePolicy(), store = liveDeskStore(root);
  const key = 'receipt-probe-' + createHash('sha256').update(host.host).digest('hex');
  const incarnation = JSON.stringify([host.registryHealthAt, host.registryHealthRevision]);
  const clock = opts.clock ?? (() => now);
  let begun = false;
  let job: Job | null = store.withLock(key, () => {
    const previous = store.read(key);
    const age = previous ? Math.max(0, now - Date.parse(previous.updatedAt)) : Infinity;
    if (previous?.params.incarnation === incarnation && age < (previous.status === 'done' ? p.age : p.retry)
      && previous.status !== 'running') return previous;
    if (previous?.status === 'running' && previous.params.incarnation === incarnation) return previous;
    if (!head) {
      const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
      const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
      head = gitAt(HQ_REPO_DIR)(['rev-parse', 'origin/main']).stdout.trim();
    }
    if (!/^[a-f0-9]{40}$/.test(head ?? '')) return null;
    const at = new Date(clock()).toISOString();
    const proven = previous?.params.incarnation === incarnation && provenGreen(previous) ? previous!.updatedAt : undefined;
    const next = { schema: 1, key, kind: 'receipt-probe', by: 'GUARDIAN', status: 'running' as const,
      host: host.host, params: { pr: '1', head: head!, main: head!, incarnation, ...(proven ? { proven } : {}) }, attempt: (previous?.attempt ?? 0) + 1,
      submittedAt: at, queuedAt: at, startedAt: at, updatedAt: at };
    store.write(next);
    store.event({ ev: 'receipt-probe-started', key, host: host.host, attempt: next.attempt });
    begun = true;
    return next;
  });
  if (!job) return false;
  if (job.status === 'running') {
    // One proof covers its own time and the run of the next one, no longer.
    const kept = job.params.proven !== undefined && now - Date.parse(job.params.proven) < 2 * p.age; // not-policy: its own time plus one renewal
    if (now - Date.parse(job.startedAt!) >= p.timeout) {
      store.withLock(key, () => {
        const current = store.read(key);
        if (current?.status === 'running' && current.attempt === job!.attempt)
          store.write({ ...current, status: 'failed', updatedAt: new Date(now).toISOString(), result: { rc: null, why: 'infra receipt probe timeout' } });
      });
      return false;
    }
    // DESK-PASS-ENDS-IN-TIME: a probe talks to the host over ssh. Asked one after another inside the desk's pass, nine new spots held every check
    // of the queue for minutes. Its own process asks now, and this and later passes only read what it found.
    if (opts.start) {
      if (begun) try { opts.start(job); } catch { /* it times out and is tried again */ }
      return kept;
    }
    job = runJobOnce(root, key, () => now, { ...opts, expectedAttempt: job.attempt });
  }
  return provenGreen(job);
}

/** The probe's own process: start it on the host, then read until its receipt is back or its time is up. */
export async function runProbe(root: string, key: string, expectedAttempt?: number, opts: RunJobOnceOpts = {}, pauseMs = receiptProbePolicy().read): Promise<Job | null> {
  const until = Date.now() + receiptProbePolicy().timeout;
  for (;;) {
    const job = runJobOnce(root, key, Date.now, { ...opts, expectedAttempt });
    if (job?.status !== 'running' || (expectedAttempt !== undefined && job.attempt !== expectedAttempt) || Date.now() + pauseMs >= until) return job;
    await Bun.sleep(pauseMs); // the host is still at work: a read each moment would only be more ssh
  }
}

// Other programs than `eln` read the desk's room too: their own file cannot run a job, so the probe's process is always the program itself.
const startProbe = (job: Job) => liveLaunch(job, undefined, fileURLToPath(new URL('../../../bin/elanous.mjs', import.meta.url)));

export function spotReceiptRoom(room: readonly RoomHost[], facts: ReadonlyMap<string, HostFact>, root: string, now: number,
  probe = (r: string, f: HostFact, at: number) => spotReceiptReady(r, f, at, { start: startProbe, clock: Date.now })): RoomHost[] {
  return room.filter(row => {
    const fact = facts.get(row.host.toLowerCase());
    if (!fact) return false;
    if (!isSpotFact(fact)) return true;
    try { return probe(root, fact, now); } catch { return false; }
  });
}
