import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const policyUrl = new URL('../../packs/release-ops/git-push.yaml', import.meta.url);

export function gitPushTimeoutMs(): number {
  const policy = parse(readFileSync(policyUrl, 'utf8')) as { timeoutMs?: unknown } | null;
  const timeout = policy?.timeoutMs;
  if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout <= 0) {
    throw new Error('Git push policy requires a positive integer timeoutMs');
  }
  return timeout;
}
