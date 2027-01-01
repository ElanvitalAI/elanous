import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-main-c7fe079eba9f7ccaa1c1-rest-remaining.js';

test('registered supervisor scene executes the failed publish path', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const id = 'FU-MAIN-C7FE079EBA9F7CCAA1C1-REST-REMAINING';
  const base = 'fu-main-c7fe079eba9f7ccaa1c1-rest-remaining';
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${base}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const expectations = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${base}.json`), 'utf8'));
  expect(expectations.entries[`supervisors/${id}`].expect).toBe('green');
  const events: unknown[] = [];
  const ctx = { recorder: { event: (name: string, value: unknown) => events.push([name, value]) } } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios[0]!.id).toBe(id);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([['release-surgery-failed-publish', { test: 'src/release-loop/release-graph-quick-surgery.test.ts', passed: 1, failed: 0 }]]);
});
