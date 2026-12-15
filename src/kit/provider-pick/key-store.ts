// kit/provider-pick — where a person's own keys live. One interface, two adapters: the Elanous desktop's vault (`eln secret` · this
// file) and Atelier's Electron safeStorage (key-store-safe-storage.ts · the Atelier hand). list() gives names only — never values.
export interface KeyStore {
  has(ref: string): Promise<boolean>;
  get(ref: string): Promise<string | null>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<void>;
  list(): Promise<string[]>;
}

/** The Elanous vault (`eln secret` backend of this install). */
export function vaultKeyStore(): KeyStore {
  const vault = () => import('../../nexus/config/secrets/index.js');
  return {
    async has(ref) { return !!(await (await vault()).getSecretAsync(ref)); },
    async get(ref) { return (await (await vault()).getSecretAsync(ref)) ?? null; },
    async set(ref, value) { await (await vault()).setSecretAsync(ref, value); },
    async delete(ref) { await (await vault()).deleteSecretAsync(ref); },
    async list() { return (await vault()).listSecretIdsAsync(); },
  };
}

/** In memory — tests and scenes only. */
export function memoryKeyStore(initial: Record<string, string> = {}): KeyStore {
  const m = new Map(Object.entries(initial));
  return {
    async has(ref) { return m.has(ref) && !!m.get(ref); },
    async get(ref) { return m.get(ref) ?? null; },
    async set(ref, value) { m.set(ref, value); },
    async delete(ref) { m.delete(ref); },
    async list() { return [...m.keys()]; },
  };
}
