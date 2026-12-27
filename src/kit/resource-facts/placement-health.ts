import type { HostFact } from './types.js';

export function registryBlock(f: HostFact, purpose: string): string | null {
  if (f.state && f.state !== 'active') return `registry state ${f.state}`;
  if (f.registryHealth === 'unmeasured' || (!f.registryHealth && f.health === 'unknown')) return 'registry health unmeasured';
  // A planned reservation also derives degraded health. Preserve the lane's maintenance reason.
  if (purpose === 'tsc' && f.health === 'reserved' && f.note === 'maintenance window') return healthBlock(f);
  if (purpose === 'tsc' && f.registryHealth && f.registryHealth !== 'ready') return `registry health ${f.registryHealth}`;
  return null;
}

export function healthBlock(f: HostFact): string | null {
  if (f.health === 'unhealthy') return `unhealthy${f.note ? ` (${f.note})` : ''}`;
  if (f.health === 'reserved') return `reserved${f.note ? ` (${f.note})` : ''}`;
  return null;
}
