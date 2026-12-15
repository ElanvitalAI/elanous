import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './UX-MAIL-374577.js';

test('UX-MAIL-374577 is registered as green in the discovered expectation table', () => {
  const table = readSimWorldExpectTable(fileURLToPath(new URL('../../worlds/expect/supervisors/UX-MAIL-374577.json', import.meta.url)));
  expect(table.entries['supervisors/UX-MAIL-374577']?.expect).toBe('green');
});

test('UX-MAIL-374577: six resolved PRs stay closed and the stale open PR re-gates', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } } } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map((e) => e.kind)).toEqual(['ux.mail.triage']);
  expect(events[0]?.data).toMatchObject({ mail: 374577, resolved: 6, regate: [45593], refused: [45593] });
});
