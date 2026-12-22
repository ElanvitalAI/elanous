import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldScenarios } from './subagent-fleet-manual.js';
import type { SimWorldScenarioContext } from '../types.js';

const expected = JSON.parse(readFileSync(resolve(import.meta.dir,
  '../../worlds/expect/elan-organ/subagent-fleet-manual.json'), 'utf8'));
for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    const events: string[] = [];
    const result = await scene.run({
      recorder: { event: (name: string) => events.push(name) },
    } as unknown as SimWorldScenarioContext);
    expect(expected.entries[`elan-organ/${scene.id}`].expect).toBe('green');
    expect(result).toEqual({ ok: true });
    expect(events).toContain('fleet.manual.checked');
  }, 120_000); // 출처: docs-cli-check.ts allows 60s per CLI help subprocess; this scene reads multiple help surfaces.
}
