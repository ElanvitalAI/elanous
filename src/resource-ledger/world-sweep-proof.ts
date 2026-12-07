import type { SweepReport } from './world-discover.js';
import { REGISTRIES_SCOPE } from './world-registry.js';

/** Published only when a host probe completed and the sweep artifact was written. */
export type WorldSweepProof = SweepReport & { seeded: number };

const nonnegative = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) >= 0;

/** Returns the observed time only for a complete, successful host sweep artifact. */
export function worldSweepProofAt(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const { at, lines, seeded, scopes } = value as Partial<WorldSweepProof>;
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at
    || typeof lines !== 'number' || !nonnegative(lines) || !nonnegative(seeded) || !Array.isArray(scopes) || lines < scopes.length) return null;
  if (!scopes.every(row => row && typeof row.scope === 'string' && row.scope.trim()
    && typeof row.ok === 'boolean' && (row.error === null || typeof row.error === 'string')
    && [row.seen, row.appeared, row.gone, row.declared].every(nonnegative))) return null;
  return scopes.some(row => row.scope !== REGISTRIES_SCOPE && row.ok && row.error === null) ? Date.parse(at) : null;
}
