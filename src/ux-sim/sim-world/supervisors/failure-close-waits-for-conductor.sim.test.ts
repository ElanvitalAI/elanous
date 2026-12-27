import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './failure-close-waits-for-conductor.js';

test('failure close waits, refuses changed records, and deduplicates', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-close-scene-'));
  const events: { name: string; data: Record<string, unknown> }[] = [];
  try {
    const recorder = { event: (name: string, data: Record<string, unknown>) => events.push({ name, data }) };
    const scene = simWorldScenarios[0]!;
    expect(await scene.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events.filter(event => event.name === 'failure-close-check').map(event => [event.data.id, event.data.ok])).toEqual([
      ['C1', true], ['E1', true], ['U1', true],
    ]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
