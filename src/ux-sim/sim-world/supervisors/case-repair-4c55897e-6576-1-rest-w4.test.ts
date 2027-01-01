import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './case-repair-4c55897e-6576-1-rest-w4.js';

test('ownerless intake repair scene stays green with an isolated run ledger', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ownerless-w4-'));
  const previousStateDir = process.env.ELANOUS_STATE_DIR;
  const stateDir = join(universeRoot, 'state');
  process.env.ELANOUS_STATE_DIR = stateDir;
  try {
    const row = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/case-repair-4c55897e-6576-1-rest-w4.json'), 'utf8'));
    expect(row.entries['supervisors/CASE-REPAIR-4C55897E-6576-1-REST-W4'].expect).toBe('green');
    const events: string[] = [];
    const ctx = { universeRoot, recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['ownerless-intake-goal', 'ownerless-repair']);
  } finally {
    if (previousStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousStateDir;
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
