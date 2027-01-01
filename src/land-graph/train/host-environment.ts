import { recordFailure } from '../../kit/failure-inbox/index.js';
import { isInfraOutcome, launchKey, submit } from '../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../kit/gate-desk/live.js';
import type { Receipt } from '../land-graph.js';
import { preexistingOnly } from '../receipt-rules.js';
import { redVerdict, TIMEOUT_EXIT } from '../red-receipt.js';
import type { QueueDrop } from './queue-drop.js';

const droppedToken = (drop: Pick<QueueDrop, 'pr' | 'head' | 'at'>) => `dropped-green:${drop.pr}:${drop.head}:${drop.at}`;

/** What the one check on another server said about a dropped green. */
export interface SecondCheck { said: 'waiting' | 'green' | 'red' | 'unmeasured'; why: string }

/** Ended without a result (server fault, taken back, or never asked within the desk's own queue limit) = unmeasured, never green and never red. */
export function secondCheck(root: string, drop: Pick<QueueDrop, 'pr' | 'head' | 'at'>, now: number): SecondCheck {
  const kind = loadJobKinds().kinds.get('pregate-light')!, token = droppedToken(drop);
  const job = liveDeskStore(root).read(launchKey(kind, { pr: String(drop.pr), head: drop.head }));
  if (job?.params.infra_retry !== token) {
    const waitedMin = (now - Date.parse(drop.at)) / 60_000; // not-policy: unit conversion
    return kind.queuedMaxMin && waitedMin > kind.queuedMaxMin ? { said: 'unmeasured', why: 'no second check was asked for' } : { said: 'waiting', why: 'not asked for yet' };
  }
  if (job.status === 'queued' || job.status === 'running') return { said: 'waiting', why: job.status };
  if (job.status === 'done' && job.result?.rc === 0) return { said: 'green', why: 'passed' };
  const why = [job.result?.why, job.result?.outTail, job.cancellation?.why].filter(Boolean).join(' · ') || 'the check did not pass';
  return { said: job.status === 'lost' || job.status === 'cancelled' || isInfraOutcome(job) ? 'unmeasured' : 'red', why };
}

/** Submit the drop's stable token to the existing desk; the failed host is a hard placement exclusion. */
export function retryDroppedGreen(root: string, drop: QueueDrop, now: number, ledger: (row: Record<string, unknown>) => void) {
  if (!drop.retryEligible || !drop.host) return;
  const token = droppedToken(drop);
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const params = { pr: String(drop.pr), head: drop.head, failed_host: drop.host, infra_retry: token, regate: token };
    const key = launchKey(kinds.kinds.get('pregate-light')!, params);
    const current = store.read(key);
    if (current?.params.infra_retry === token) {
      if (current.status === 'failed' || current.status === 'lost' || (current.status === 'done' && current.result?.rc !== 0)) {
        ledger({ event: 'train.dropped-green-stopped', pr: drop.pr, head: drop.head, host: current.host ?? null,
          reason: current.result?.why ?? current.result?.outTail ?? 'check did not pass', job: key });
      }
      return;
    }
    const outcome = submit(store, kinds, { kind: 'pregate-light', by: 'TRAIN', params }, now,
      job => job.params.infra_retry === token ? 'drop already checked' : undefined);
    if (outcome.job.params.infra_retry === token && (!outcome.reused || outcome.reason === undefined)) ledger({ event: 'train.dropped-green-retry', pr: drop.pr,
      head: drop.head, from: drop.host, reason: drop.why, job: outcome.job.key, action: 'retry-other-host' });
  } catch (error) { ledger({ event: 'train.dropped-green-retry-pending', pr: drop.pr, head: drop.head, host: drop.host, reason: drop.why, error: String(error) }); }
}

export function hostEnvironment(r: Receipt, head: string) {
  if (r.inferredHost || r.reusedFrom || r.head !== head || !r.host || !r.red) return false;
  return r.hostDisagreement || (redVerdict(r)?.kind === 'focused-only'
    && r.red.failed.some(s => s.name === 'focused' && s.exit !== TIMEOUT_EXIT)
    && preexistingOnly(r.focusedBaseline));
}

/** One intent per measured RED. The desk owns registry/tag selection, room and hard exclusion. */
export function retryHost(root: string, pr: number, red: Receipt, now: number,
  ledger: (row: Record<string, unknown>) => void) {
  const { host, head } = red;
  const token = `host-environment:${host}:${red.mtimeMs}`;
  const event = { event: 'train.host-environment', cls: 'host-environment', pr, head, host,
    greenHost: red.disagreeingGreenHost, baseline: red.focusedBaseline, failed: red.red?.failed };
  try {
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    const kind = 'pregate-light';
    const params = { pr: String(pr), head, failed_host: host, regate: token, infra_retry: token };
    const key = launchKey(kinds.kinds.get(kind)!, params);
    const current = store.read(key);
    const outcome = submit(store, kinds, { kind, by: 'TRAIN', params }, now,
      job => job.params.regate === token && job.status === 'done' ? 'already measured' : undefined);
    // Record only when the desk actually accepted this regate token (a running or superseded job keeps its own params).
    if (current?.params.regate !== token && outcome.job.params.regate === token) {
      const id = recordFailure('Host environment failed pregate', { kind: 'host', ref: host, by: 'TRAIN',
        evidence: JSON.stringify({ ...event, receipt: red.dir }) }, root, now);
      ledger({ ...event, id, job: key, action: 'retry-other-host' });
    }
  } catch (error) {
    ledger({ ...event, action: 'retry-pending', error: String(error) });
  }
}
