import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/captain-makes-elans-rest-c3.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

test('captain and explicit wake continue with role-unknown legacy rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-legacy-role-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContainEqual({ kind: 'captain.role-reused', data: { elan: 'elan-mice-analyst-2', fresh: 'elan-mice-analyst-3' } });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
