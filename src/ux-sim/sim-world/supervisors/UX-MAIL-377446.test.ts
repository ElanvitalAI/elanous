import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './UX-MAIL-377446.js';

test('UX-MAIL-377446 is registered as green in the discovered expectation table', () => {
  const table = readSimWorldExpectTable(fileURLToPath(new URL('../../worlds/expect/supervisors/UX-MAIL-377446.json', import.meta.url)));
  expect(table.entries['supervisors/UX-MAIL-377446']?.expect).toBe('green');
});

test('UX-MAIL-377446: the four review findings of PR #45580 are answered', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } } } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events[0]?.data).toMatchObject({ mail: 377446, pr: 45580, open: [] });
});
