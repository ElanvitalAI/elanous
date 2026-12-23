import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SERVICES-MOVE-TO-NEW-INSTALL-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('isolated service installs preserve settings and refuse unreadable files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'telegram-service-sim-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot: root, seed: 1, recorder: { event: (_: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(2);
    const expectations = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/GOAL-SERVICES-MOVE-TO-NEW-INSTALL-PROOF.json'), 'utf8'));
    expect(expectations.entries['supervisors/GOAL-SERVICES-MOVE-TO-NEW-INSTALL-PROOF'].expect).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
