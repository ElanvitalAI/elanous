import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { assertSecretStoreReady } from './startup.js';
import { mergeSecretStores } from './merge.js';

test('first-run startup remains available; a recorded generation requires the store and raises one card', () => {
  const root = mkdtempSync(join(tmpdir(), 'secret-sync-startup-'));
  const originalCwd = process.cwd();
  try {
    // An installed Nexus can start outside a Git checkout. Exercise that path
    // without consulting the test runner's repository or its remote refs.
    process.chdir(root);
    const path = join(root, 'secrets.json');
    expect(() => assertSecretStoreReady(path)).not.toThrow();
    writeFileSync(join(root, 'secret-sync.generation'), '7\n');
    expect(() => assertSecretStoreReady(path)).toThrow(/Restore sync generation 7/);
    expect(() => assertSecretStoreReady(path)).toThrow(/Restore sync generation 7/);
    expect(existsSync(path)).toBe(false);
    expect(new DecisionLedger({ stateDir: root }).list({ status: 'all' })).toHaveLength(1);
    writeFileSync(path, '{"version":1,"syncGeneration":7,"secrets":{"EXAMPLE":"fake-canary"}}');
    expect(() => assertSecretStoreReady(path)).not.toThrow();
  } finally {
    process.chdir(originalCwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test('store merge uses per-name generations and retains names from both sides', () => {
  const merged = mergeSecretStores(
    { version: 1, syncGeneration: 8, secretGenerations: { SHARED: 2 }, secrets: { LOCAL: 'fake-a', SHARED: 'fake-old' } },
    { version: 1, syncGeneration: 4, secrets: { REMOTE: 'fake-b', SHARED: 'fake-new', LOCAL: 'fake-stale' } },
    Buffer.alloc(32, 1),
  );
  expect(Object.keys(merged.secrets).sort()).toEqual(['LOCAL', 'REMOTE', 'SHARED']);
  expect(merged.secrets.SHARED === 'fake-new').toBe(true);
  expect(merged.secrets.LOCAL === 'fake-a').toBe(true);
  expect(merged.syncGeneration).toBe(8);
  expect(merged.secretGenerations).toEqual({ LOCAL: 8, REMOTE: 4, SHARED: 4 });
});
