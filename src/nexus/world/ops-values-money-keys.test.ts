import { test, expect } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueWriterKey, verifyDesiredWriter, WorldWriteRejected } from './guard.js';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import { parse } from 'yaml';
import { opsRegistryPath } from '../../kit/ops-values/reader.js';
import { parseOpsRegistry, ruleFor } from '../../kit/ops-values/index.js';

test('money keys remain registered with their deferred YAML-only policy', () => {
  const reg = parseOpsRegistry(parse(readFileSync(opsRegistryPath(), 'utf8')));
  const deferred = 'burst-actuators.yaml#hand_pool.provider_usd_per_hand_hour';
  for (const key of [
    'burst-actuators.yaml#hand_pool.budget_usd_per_day',
    deferred,
    'llm/hands.yaml#claude_code.scale.max',
  ]) {
    if (key === deferred) {
      expect(reg.deferred[key]).toBe('money — YAML only');
      expect(ruleFor(reg, key)).toBeNull();
    } else {
      expect(reg.deferred[key]).toBeUndefined();
      expect(ruleFor(reg, key)).not.toBeNull();
    }
  }
});

test('malformed signature is a typed rejection', () => {
  const root = mkdtempSync(join(tmpdir(), 'money-guard-'));
  try {
    issueWriterKey(root, 'OP');
    expect(() => verifyDesiredWriter(root, { by: 'OP', signature: undefined as unknown as string }, {})).toThrow(WorldWriteRejected);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('event rows migrate idempotently and rejected writes remain audited', () => {
  const root = mkdtempSync(join(tmpdir(), 'money-migrate-'));
  try {
    let store = OpsValueStore.open(root)!;
    store.reject('key', 1, 'OP', 'test', 'refused', new Date().toISOString());
    store.close();
    store = OpsValueStore.open(root)!;
    expect(store.history()[0]).toMatchObject({ type: 'rejected', error: 'refused' });
    store.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
