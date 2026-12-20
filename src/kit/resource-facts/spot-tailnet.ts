import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export const SPOT_POLICY_PATH = 'graphs/policies/guardian-spot-workers.yaml';

export function spotTailnetIdentity(providers: Record<string, unknown>) {
  const { join_key_secret: joinKeySecret, tailnet_tag: tailnetTag } = providers;
  if (typeof joinKeySecret !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(joinKeySecret)
    || typeof tailnetTag !== 'string' || !/^tag:[a-z][a-z0-9-]*$/.test(tailnetTag)) {
    throw new Error('Invalid guardian-spot-workers providers tailnet identity');
  }
  return { joinKeySecret, tailnetTag };
}

// Keep the guardian reader independent of the actuator graph and its resource-facts imports.
export function spotTailnetTag(): string | null {
  try {
    const doc = parse(readFileSync(resolve(import.meta.dir, '../../..', SPOT_POLICY_PATH), 'utf8'));
    return spotTailnetIdentity(doc.providers).tailnetTag;
  } catch {
    // Invalid policy blocks new launches. Keep HQ self and explicit ephemeral observations available.
    return null;
  }
}
