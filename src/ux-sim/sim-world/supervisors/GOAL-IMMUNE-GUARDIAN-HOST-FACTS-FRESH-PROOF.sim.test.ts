import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-IMMUNE-GUARDIAN-HOST-FACTS-FRESH-PROOF.js';

test('stale Guardian host facts refresh once through the live writer', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'guardian-facts-fresh-'));
  const events: unknown[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed: 1,
      recorder: { event: (_kind: string, data: unknown) => { events.push(data); } } } as unknown as SimWorldScenarioContext);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    const shard = JSON.parse(readFileSync(new URL('../../worlds/expect/supervisors/GOAL-IMMUNE-GUARDIAN-HOST-FACTS-FRESH-PROOF.json', import.meta.url), 'utf8'));
    expect(shard.entries['supervisors/GOAL-IMMUNE-GUARDIAN-HOST-FACTS-FRESH-PROOF'].expect).toBe('green');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
