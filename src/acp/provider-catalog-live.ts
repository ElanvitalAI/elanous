import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { parse } from 'yaml';
import { ACP_BACKENDS } from './backend-registry.js';
import { resolveAcpBinPath } from './client.js';
import { createProviderCatalog } from './provider-catalog.js';
import { createProviderCatalogStore } from './provider-catalog-store.js';

export function createLiveProviderCatalog(stateRoot?: string) {
  return createProviderCatalog({
    builtins: Object.values(ACP_BACKENDS),
    ...createProviderCatalogStore(stateRoot),
    resolveExecutable(spec) {
      const builtin = Object.hasOwn(ACP_BACKENDS, spec.id);
      const resolved = resolveAcpBinPath(spec, builtin ? {} : { installRoots: [] });
      return resolved.ok && isAbsolute(resolved.path) ? resolved.path : undefined;
    },
    async registry() {
      const { registryUrl, requestTimeoutMs } = parse(
        readFileSync(new URL('../../graphs/policies/acp-provider-catalog.yaml', import.meta.url), 'utf8'),
      ) as { registryUrl: string; requestTimeoutMs: number };
      const response = await fetch(registryUrl, { signal: AbortSignal.timeout(requestTimeoutMs) });
      if (!response.ok) throw new Error(`ACP registry HTTP ${response.status}`);
      return response.json();
    },
  });
}
