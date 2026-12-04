import type { CloudEvent } from './cloud-lifecycle.js';
import { recordCloudLifecycleEvent } from './resource-ledger.js';

/** Audit adapter for the resource ledger. The caller must separately establish Nexus identity and fencing. */
export function resourceLedgerCloudAudit(path?: string): (event: CloudEvent) => Promise<void> {
  return async event => {
    const at = new Date(event.at).toISOString();
    recordCloudLifecycleEvent({ event: 'cloud-lifecycle', at, host: event.host, action: event.action,
      phase: event.phase, actor: event.actor, reason: event.reason, state: event.state, hourlyUsd: event.hourlyUsd }, path);
  };
}
