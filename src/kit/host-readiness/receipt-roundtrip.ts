// GUARDIAN owns this readiness measurement. No pregate slot is handed to an unproven spot.
// Observation: desk job/receipt/events. Decision: bounded YAML freshness + current incarnation.
// Recovery: hold the spot, retry the probe; preserve transport diagnostics for GUARDIAN.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { HostFact } from '../resource-facts/types.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import type { RoomHost } from '../gate-desk/index.js';
import { liveDeskStore, runJobOnce, type RunJobOnceOpts } from '../gate-desk/live.js';

export function receiptProbePolicy() {
  const p = parse(readFileSync(new URL('../../../graphs/policies/pregate-light.yaml', import.meta.url), 'utf8')).receipt_probe;
  const seconds = (v: unknown) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw Error('Invalid receipt probe policy');
    return Math.max(1, Math.min(3600, Math.floor(v))) * 1000;
  };
  return { age: seconds(p.max_age_seconds), timeout: seconds(p.timeout_seconds), retry: seconds(p.retry_seconds) };
}

export function spotReceiptReady(root: string, host: HostFact, now: number, opts: RunJobOnceOpts = {}, head?: string): boolean {
  const p = receiptProbePolicy(), store = liveDeskStore(root);
  const key = 'receipt-probe-' + createHash('sha256').update(host.host).digest('hex');
  const incarnation = JSON.stringify([host.registryHealthAt, host.registryHealthRevision]);
  let job = store.withLock(key, () => {
    const previous = store.read(key);
    const age = previous ? now - Date.parse(previous.updatedAt) : Infinity;
    if (previous?.params.incarnation === incarnation && age >= 0 && age < (previous.status === 'done' ? p.age : p.retry)
      && previous.status !== 'running') return previous;
    if (previous?.status === 'running' && previous.params.incarnation === incarnation) return previous;
    if (!head) {
      const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
      const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
      head = gitAt(HQ_REPO_DIR)(['rev-parse', 'origin/main']).stdout.trim();
    }
    if (!/^[a-f0-9]{40}$/.test(head ?? '')) return null;
    const at = new Date(now).toISOString();
    const next = { schema: 1, key, kind: 'receipt-probe', by: 'GUARDIAN', status: 'running' as const,
      host: host.host, params: { pr: '1', head: head!, main: head!, incarnation }, attempt: (previous?.attempt ?? 0) + 1,
      submittedAt: at, queuedAt: at, startedAt: at, updatedAt: at };
    store.write(next);
    store.event({ ev: 'receipt-probe-started', key, host: host.host, attempt: next.attempt });
    return next;
  });
  if (!job) return false;
  if (job.status === 'running') {
    if (now - Date.parse(job.startedAt!) >= p.timeout) {
      store.withLock(key, () => {
        const current = store.read(key);
        if (current?.status === 'running' && current.attempt === job!.attempt)
          store.write({ ...current, status: 'failed', updatedAt: new Date(now).toISOString(), result: { rc: null, why: 'infra receipt probe timeout' } });
      });
      return false;
    }
    job = runJobOnce(root, key, () => now, { ...opts, expectedAttempt: job.attempt });
  }
  if (job?.status !== 'done' || job.result?.rc !== 0) return false;
  try {
    const receipt = JSON.parse(readFileSync(job.result.receiptPath!, 'utf8'));
    return receipt.key === job.key && receipt.attempt === job.attempt && receipt.rc === 0
      && receipt.head === job.params.head && receipt.main === job.params.main
      && receipt.verdict === 'GREEN' && Array.isArray(receipt.failures) && receipt.failures.length === 0;
  } catch { return false; }
}

export function spotReceiptRoom(room: readonly RoomHost[], facts: ReadonlyMap<string, HostFact>, root: string, now: number,
  probe = spotReceiptReady): RoomHost[] {
  return room.filter(row => {
    const fact = facts.get(row.host.toLowerCase());
    if (!fact) return false;
    if (!isSpotFact(fact)) return true;
    try { return probe(root, fact, now); } catch { return false; }
  });
}
