import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { launchKey, submit } from '../gate-desk/index.js';
import type { Failure } from './index.js';
import { fileQueueStore, landTrainQueuePath } from '../../land-graph/train/queue.js';
import { dropQueueLine, queueDropFile } from '../../land-graph/train/queue-drop.js';
import { hostsFor } from '../resource-facts/index.js';
import { probeHost } from '../../worker/fleet-pool-live.js';
import { setOpsValue, unsetOpsValue } from '../ops-values/door.js';
import { opsNumber } from '../ops-values/reader.js';
export async function remedy(root: string, row: Failure) {
  const by = 'RECOVERY', why = 'Failure ' + row.id;
  if (row.door === 'queue-drop') {
    const file = landTrainQueuePath(root, root === elanousStateRoot() ? process.env : { NODE_ENV: process.env.NODE_ENV });
    const result = dropQueueLine(fileQueueStore(file), queueDropFile(file),
      { by, why, pr: Number(row.ref!.replace('#','')), head: row.head! });
    if (!result || result.kept.length) throw Error('Queue busy or head moved');
    return JSON.stringify(result.drop);
  }
  if (row.door === 'retry-host') {
    if (root !== elanousStateRoot()) throw Error('Gate action requires the selected universe');
    if (row.kind === 'pr' && row.head) {
      const { doctorDesk } = await import('../elan-organ/run-repair.js');
      const { store, kinds, prs } = doctorDesk(root);
      const pr = prs.find(p => p.number === Number(row.ref?.replace('#','')) && p.headRefOid === row.head);
      if (!pr?.files.length || security4Hits(pr.files.map(f => f.path)).length) throw Error('Unverified retry scope');
      const kind = 'pregate-light', params = { pr: String(pr.number), head: row.head };
      const job = store.read(launchKey(kinds.kinds.get(kind)!, params));
      if (job?.result?.rc === 0 && job.result.receiptPath) return 'test green ' + job.result.receiptPath;
      if (!job?.host || !['failed','lost'].includes(job.status) || /win32|windows/i.test(job.params.platform ?? ''))
        throw Error('Awaiting same-head gate evidence');
      if (job.params.infra_retry !== row.id) {
        const result = submit(store, kinds, { kind, by, params: { ...job.params, ...params,
          avoid_hosts: job.host, failed_host: job.host, exclude_hq: '1', infra_retry: row.id } }, Date.now(),
          current => current.updatedAt !== job.updatedAt ? 'Gate job changed' : undefined);
        if (!result.reused) row.retryJob = result.job.key;
      }
      throw Error('Waiting for alternate-host green receipt');
    }
    for (const host of hostsFor('pregate', { exclude: [row.ref ?? ''] })) if (await probeHost(host)) return 'host ready ' + host;
    throw Error('No ready gate host');
  }
  if (row.door !== 'single-lane' && row.door !== 'rollback') throw Error('Unlisted remedy');
  const key = 'land-train.yaml#train.max_cars', deps = { stateRoot: root };
  const result = row.door === 'rollback' ? await unsetOpsValue(key, by, why, deps)
    : await setOpsValue({ key, by, why, value: 1, untilMs: Date.now() + opsNumber('failure-inbox.yaml#failure_quick_min', root) * 60000 }, deps);
  if (!result.ok) throw Error(result.error);
  return key + ' revision ' + result.rev;
}
