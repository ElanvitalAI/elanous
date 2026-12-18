import type { BodyFact, PoolEnvelope } from './fleet-pool.js';

export const env = (extra: Partial<PoolEnvelope> = {}): PoolEnvelope => ({ taskId: 't1', description: 'd', prompt: 'p', payer: 'claude', universe: 'prod', ...extra });
export const host = (id: string, kind: BodyFact['kind'], free: number, extra: Partial<BodyFact> = {}): BodyFact =>
  ({ id: `${id}/${kind}`, kind, host: id, universe: 'prod', online: true, ramTotalMb: 64000, ramFreeMb: free, ...extra });
