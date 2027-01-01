import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mainScenarios, simWorldScenarios } from './six-ways-different-subscriptions-at-one-table.js';

test('work together preserves independent makers and records through the real entry', async () => {
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (_name: string, value: unknown) => events.push(value) } } as any);
  expect(result.ok).toBe(true);
  expect(events.length).toBe(4);
});

test('main subscription scenario retains the real member dispatch', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'subscription-scene-'));
  try {
    const events: unknown[] = [];
    const result = await mainScenarios[0]!.run({ universeRoot, recorder: { event: (_name: string, value: unknown) => events.push(value) } } as any);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBe(1);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
