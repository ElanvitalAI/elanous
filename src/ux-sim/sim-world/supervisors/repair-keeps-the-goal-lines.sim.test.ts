import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './repair-keeps-the-goal-lines.js';

test('REPAIR-KEEPS-THE-GOAL-LINES supervisor scenario passes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repair-goal-lines-'));
  const events: Array<{ event: string; data: unknown }> = [];
  try {
    const res = await simWorldScenarios[0]!.run({
      worldId: 'supervisors',
      scenarioId: 'REPAIR-KEEPS-THE-GOAL-LINES',
      seed: 1,
      engine: 'legacy',
      universeRoot,
      recorder: {
        step: () => {},
        event: (event: string, data: unknown) => { events.push({ event, data }); },
      },
    } as unknown as Parameters<typeof simWorldScenarios[0]['run']>[0]);
    expect(res).toEqual({ ok: true });
    expect(events.some(e => e.event === 'repair-keeps-the-goal-lines')).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
