import { classifyKey, loadAiConnectPolicy } from '../onboarding/ai-connect.js';
import { SERVICE_KEY_CATALOG, type ServiceKeyCatalogEntry } from './service-key-catalog.js';

/** Use the AI policy and service catalog as the shared sources of key prefixes. */
export function recognizeServiceKey(value: string, catalog: readonly ServiceKeyCatalogEntry[] = SERVICE_KEY_CATALOG): ServiceKeyCatalogEntry | undefined {
  const key = value.trim();
  if (!key) return undefined;
  const provider = classifyKey(key, loadAiConnectPolicy());
  const fromAi = provider ? catalog.find((entry: ServiceKeyCatalogEntry) => entry.envNames.includes(provider.keyEnv)) : undefined;
  const aiLength = provider ? Math.max(0, ...provider.keyPrefixes.filter((prefix: string) => key.startsWith(prefix)).map((prefix: string) => prefix.length)) : 0;
  const candidates = catalog.flatMap((entry: ServiceKeyCatalogEntry) => (entry.keyPrefixes ?? []).map((prefix: string) => ({ entry, prefix })));
  const matched = candidates.filter(({ prefix }) => key.startsWith(prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  return matched && matched.prefix.length > aiLength ? matched.entry : fromAi ?? matched?.entry;
}
