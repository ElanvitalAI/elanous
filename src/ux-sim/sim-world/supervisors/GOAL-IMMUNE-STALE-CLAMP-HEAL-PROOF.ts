import { readFileSync, writeFileSync } from 'node:fs';
import { writeClamp, readClamps, activeClamps, stageClampPath } from '../../../kit/res-organs/index.js';
import { loadFedHealthSweepPolicy, observeFederationHealth, recoverFederationHealth, verifyFederationHealthSweep } from '../../../kit/fed-health-sweep/index.js';
import type { SimWorldScenario } from '../types.js';

export function staleClampProof(root: string, variant: 'expired' | 'renewed' | 'boundary' | 'corrupt') {
  const now = new Date('2026-12-22T12:00:00Z');
  const policy = loadFedHealthSweepPolicy();
  const before = +now - policy.stageClampTtlMin * 60_000;
  const put = (stage: string, untilMs: number, at = before) => writeClamp(root, {
    stage, current: 4, step: 1, untilMs, at: new Date(at).toISOString(), why: 'Synthetic resource pressure',
  }, at);
  // Use the live producer, including its array document and per-row TTL.
  put('test', variant === 'boundary' ? +now : +now - 1);
  put('impl', +now + 1);
  const obs = observeFederationHealth(root, now);
  if (variant === 'renewed') put('test', +now + 1, +now);
  if (variant === 'corrupt') writeFileSync(stageClampPath(root), '{broken');
  const expected = variant === 'corrupt' ? '{broken' : JSON.stringify(readClamps(root).filter(c => variant === 'renewed' || c.stage !== 'test'));
  const rec = recoverFederationHealth(root, obs, 'execute-recover', now);
  const raw = readFileSync(stageClampPath(root), 'utf8');
  const applied = rec.actions.filter(a => a.action === 'prune-stage-clamp' && a.outcome === 'applied');
  if (variant === 'corrupt') return { ok: obs.staleClampCount === 1 && raw === expected && rec.unresolved.length === 1
    && rec.actions.some(a => a.action === 'recover-write-failed') };
  const verified = verifyFederationHealthSweep(root);
  const next = observeFederationHealth(root, now);
  const replay = recoverFederationHealth(root, next, 'execute-recover', now);
  const ledger = readFileSync(rec.ledgerPath, 'utf8');
  const ok = verified.outcome === 'ok' && obs.staleClampCount === 1 && JSON.stringify(JSON.parse(raw)) === expected
    && Array.isArray(JSON.parse(raw)) && next.staleClampCount === 0
    && applied.length === (variant === 'renewed' ? 0 : 1)
    && replay.actions.filter(a => a.action === 'prune-stage-clamp').length === 0
    && activeClamps(root, +now).impl === 3
    && (variant === 'renewed' ? activeClamps(root, +now).test === 3 : ledger.includes('prune-stage-clamp:test:applied'));
  return { ok };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-IMMUNE-STALE-CLAMP-HEAL-PROOF', title: 'Expired live clamp is observed, pruned and recorded once', variant: 'expired' },
  { id: 'immune-stale-clamp-renewed', title: 'Renewal between observation and recovery survives a stale finding', variant: 'renewed' },
  { id: 'immune-stale-clamp-boundary', title: 'Exact TTL expiry prunes one row and preserves the next-millisecond live clamp', variant: 'boundary' },
].map(({ id, title, variant }) => ({ id, title, async run(ctx) {
  const result = staleClampProof(ctx.universeRoot, variant as 'expired' | 'renewed' | 'boundary');
  return result.ok ? { ok: true } : { ok: false, reason: 'stale-clamp-treatment-mismatch', diff: JSON.stringify({ variant, result }) };
} }));
