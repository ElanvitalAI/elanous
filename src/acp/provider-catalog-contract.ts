import type { AcpBackendSpec } from './backend-registry.js';

export interface ProviderCatalogEntry {
  id: string;
  name: string;
  kind: 'native' | 'acp';
  installed: boolean;
  added: boolean;
  installUrl?: string;
  packageName?: string;
}

export interface ProviderCatalogResult {
  providers: ProviderCatalogEntry[];
  registryUnavailable: boolean;
}

export interface ProviderCatalogDependencies {
  builtins: readonly AcpBackendSpec[];
  registry: () => Promise<unknown>;
  resolveExecutable: (spec: AcpBackendSpec) => string | undefined;
  readAdded: () => readonly AcpBackendSpec[];
  save: (spec: AcpBackendSpec) => Promise<void>;
}
