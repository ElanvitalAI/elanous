import type { InProcessHandler } from './in-process-registry.js';

/** Pure synthetic calculations, not locks, leases, credentials, or authority. */
export const kitTriggerLockSimulationHandler: InProcessHandler = ({ input }) => {
  const v = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).syntheticLock : undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof (v as Record<string, unknown>).occupied !== 'boolean')
    return { ok: false, outcome: 'error', error: 'invalid synthetic lock' };
  const available = !(v as { occupied: boolean }).occupied;
  return { ok: true, outcome: 'done', result: { simulation: true, available }, evidence: { policy: 'trigger-lock-simulation', executed: false } };
};

export const kitSecretLeaseSimulationHandler: InProcessHandler = ({ input }) => {
  const v = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).syntheticLease : undefined;
  const ttl = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>).ttlSeconds : undefined;
  if (!Number.isSafeInteger(ttl) || (ttl as number) < 1 || (ttl as number) > 3600)
    return { ok: false, outcome: 'error', error: 'invalid synthetic lease ttl' };
  return { ok: true, outcome: 'done', result: { simulation: true, ttlSeconds: ttl }, evidence: { policy: 'secret-lease-simulation', executed: false } };
};
