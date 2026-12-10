import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './hand-raise-owner-route-2.js';

const root = mkdtempSync(join(tmpdir(), 'hand-owner-route-2-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('HAND-RAISE-OWNER-ROUTE-2', () => {
  test('delivers to the original sender and stays pending after TC, COS, and DSP replies', async () => {
    const scene = simWorldScenarios[0]!;
    const events: unknown[] = [];
    const result = await scene.run({
      engine: 'legacy',
      seed: 1,
      universeRoot: root,
      recorder: { event: (_name: string, data: unknown) => { events.push(data); } },
    } as never);
    expect(result.ok).toBe(true);
    expect(events[0]).toMatchObject({
      entranceTo: 'POLICY-OWNER',
      deliveredTo: 'POLICY-OWNER',
      pendingAfterTc: true,
      pendingAfterCos: true,
      pendingAfterDsp: true,
    });
  });
});
