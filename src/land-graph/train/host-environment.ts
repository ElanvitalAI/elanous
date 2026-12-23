import { recordFailure } from '../../kit/failure-inbox/index.js';
import { launchKey, submit } from '../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../kit/gate-desk/live.js';
import type { Receipt } from '../land-graph.js';
import { preexistingOnly } from '../receipt-rules.js';
import { redVerdict, TIMEOUT_EXIT } from '../red-receipt.js';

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
