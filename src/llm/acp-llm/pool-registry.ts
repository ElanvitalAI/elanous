import { ACP_LLM_BACKENDS, type AcpLlmBackendId } from './backends.js';
import { AcpLlmPool, type PoolDeps } from './pool.js';

const pools = new Map<AcpLlmBackendId, AcpLlmPool>();

/** The process-wide pool for a backend (tests pass their own deps through `acpLlmPoolFor`). */
export function acpLlmPoolFor(backend: AcpLlmBackendId, deps?: PoolDeps): AcpLlmPool {
  let pool = pools.get(backend);
  if (!pool || deps) {
    pool = new AcpLlmPool(ACP_LLM_BACKENDS[backend], deps);
    pools.set(backend, pool);
  }
  return pool;
}

export async function disposeAcpLlmPools(): Promise<void> {
  const all = [...pools.values()];
  pools.clear();
  await Promise.all(all.map((p) => p.dispose()));
}
