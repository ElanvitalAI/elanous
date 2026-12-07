import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SecretsFile } from '../../nexus/config/types.js';

export function secretDigest(key: Uint8Array, name: string, value: string): Buffer {
  return createHmac('sha256', key).update(JSON.stringify([name, value])).digest();
}

/** Legacy stores have generation zero. For tied conflicts keep the local copy. */
export function mergeSecretStores(local: SecretsFile, incoming: SecretsFile, digestKey: Uint8Array): SecretsFile {
  const secrets = { ...local.secrets };
  const secretGenerations: Record<string, number> = Object.assign(Object.create(null), local.secretGenerations);
  for (const name of Object.keys(local.secrets)) {
    secretGenerations[name] = Object.hasOwn(secretGenerations, name) ? secretGenerations[name]! : local.syncGeneration ?? 0;
  }
  for (const [name, value] of Object.entries(incoming.secrets)) {
    const next = incoming.secretGenerations && Object.hasOwn(incoming.secretGenerations, name)
      ? incoming.secretGenerations[name]! : incoming.syncGeneration ?? 0;
    const present = Object.hasOwn(secrets, name);
    if (present && next <= secretGenerations[name]!) continue;
    if (!present || !timingSafeEqual(secretDigest(digestKey, name, secrets[name]!), secretDigest(digestKey, name, value))) {
      Object.defineProperty(secrets, name, { value, enumerable: true, writable: true, configurable: true });
    }
    Object.defineProperty(secretGenerations, name, { value: next, enumerable: true, writable: true, configurable: true });
  }
  return { ...local, secrets, secretGenerations, syncGeneration: Math.max(local.syncGeneration ?? 0, incoming.syncGeneration ?? 0) };
}
