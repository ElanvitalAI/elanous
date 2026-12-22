// FLEET-DESKTOP-STOP-CAPSULE: the authenticated instance owner delegates to the
// registered worker owner. Client-supplied requester/owner fields are never used.
// Observation: canonical stop ledger. Judgment: owner credential + worker stop door.
// Recovery: pending/refused/failed remain explicit; only a confirmed stop changes the row.
import { requestStop, stopLedgerPath } from '../../agent/stop-request.js';
import type { WorkerRegistrySnapshot } from '../worker-registry/types.js';

export async function handleDesktopCapsuleStop(req: Request, stateRoot: string,
  snapshot?: () => WorkerRegistrySnapshot): Promise<Response> {
  if (req.method !== 'POST') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const input = await req.json().catch(() => null);
  if (!input || typeof input.id !== 'string' || !input.id.trim())
    return Response.json({ error: 'missing-id' }, { status: 400 });
  if (!snapshot) return Response.json({ error: 'worker-registry-unavailable' }, { status: 503 });
  try {
    const worker = snapshot().workers.find(row => row.id === input.id);
    if (!worker) return Response.json({ error: 'not-found' }, { status: 404 });
    const result = await requestStop({ who: 'desktop:bearer-match', target: `worker:${worker.id}`,
      reason: 'Desktop stop requested', ...(worker.owner ? { requester: worker.owner } : {}),
    }, undefined, { ledgerPath: stopLedgerPath(stateRoot) });
    const outcome = result.outcome;
    const status = outcome.stopped ? 'stopped' : outcome.alreadyEnded ? 'finished'
      : outcome.reason === 'pending' ? 'pending' : outcome.failed ? 'failed' : 'refused';
    return Response.json({ id: worker.id, status, outcome }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return Response.json({ error: 'stop-unavailable' }, { status: 503 });
  }
}
