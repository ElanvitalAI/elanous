import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('supervisors/CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'login-lost-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC',
      seed: 1, engine: 'both', stateRoot, runId: 'login-lost', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    expect(result.counts.pass).toBe(2);
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

for (const seed of [2, 3]) test(`supervisors/CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC seed ${seed}`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'login-switch-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC',
      seed, engine: 'both', stateRoot, runId: `login-switch-${seed}`, expectBaseFile: null, isolate: 'inline' });
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    expect(result.counts.pass).toBe(2);
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
