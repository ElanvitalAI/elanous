// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:secret-lease` graph node handler (in-process · zero shell).
import { codexAuthMeta, refreshDue } from '../../kit/credential-keeper/index.js';
import { evaluateHostLeasePolicy } from '../../kit/guard/index.js';
import type { InProcessHandlerResult } from '../in-process-registry.js';
import { asString, type KitNodeRequest } from './shared.js';

export function runSecretLeaseKitNode(req: KitNodeRequest): InProcessHandlerResult {
  const { inputs } = req;
  const host = asString(inputs.host, 'sim-host');
  const consumer = asString(inputs.consumer, 'graph-runner');
  const purpose = asString(inputs.purpose, 'pregate');
  const authHome = asString(inputs.authHome);
  const beforeH = typeof inputs.beforeH === 'number' ? inputs.beforeH : 24;
  const afterDays = typeof inputs.afterDays === 'number' ? inputs.afterDays : 7;
  const lease = evaluateHostLeasePolicy({ host, consumer, purpose });
  const meta = authHome ? codexAuthMeta(authHome) : null;
  const refreshDueReason = meta
    ? refreshDue({ provider: 'openai-codex', expiresAt: meta.expiresAt, lastRefresh: meta.lastRefresh, refreshable: meta.refreshable, home: authHome }, Date.now(), { beforeH, afterDays })
    : null;
  return {
    ok: lease.allowed,
    outcome: lease.allowed ? 'ok' : 'fail',
    result: {
      host,
      consumer,
      purpose,
      lease,
      // Metadata only (connected · expiresAt · lastRefresh · refreshable); secret token values never leave the kit.
      credentialMeta: meta,
      refreshDueReason,
    },
    ...(lease.allowed ? {} : { error: `host lease denied: ${lease.reason ?? 'restricted'}` }),
    evidence: { executor: 'kit', kit: 'secret-lease', allowed: lease.allowed },
  };
}
