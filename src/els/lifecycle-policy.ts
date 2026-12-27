import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export function loadElsLifecyclePolicy() {
  const raw = parse(readFileSync(new URL('../../graphs/policies/els-lifecycle.yaml', import.meta.url), 'utf8'));
  if (raw?.version !== 1) throw new Error('Invalid els lifecycle policy version');
  const positive = (key: string): number => {
    const value = raw[key];
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid els lifecycle policy field ${key}`);
    return value;
  };
  return {
    clientIdleMs: positive('client_idle_ms'),
    orphanIdleMs: positive('orphan_idle_minutes') * 60_000,
    timeoutMs: positive('operation_timeout_ms'),
    retryMs: positive('retry_ms'),
    testOwnerPollMs: positive('test_owner_poll_ms'),
  };
}
