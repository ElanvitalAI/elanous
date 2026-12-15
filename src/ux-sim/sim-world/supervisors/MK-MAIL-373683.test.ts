import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MK-MAIL-373683.js';

test('MK-MAIL-373683 is registered as green in the discovered expectation table', () => {
  const table = readSimWorldExpectTable(fileURLToPath(new URL('../../worlds/expect/supervisors/MK-MAIL-373683.json', import.meta.url)));
  expect(table.entries['supervisors/MK-MAIL-373683']?.expect).toBe('green');
});

test('MK-MAIL-373683: free signup is open — no held page, member link loads the form', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } } } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
