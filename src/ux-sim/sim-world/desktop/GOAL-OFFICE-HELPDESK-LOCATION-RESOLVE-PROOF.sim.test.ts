import { expect, test } from 'bun:test';
import { resolveHelpdeskLocation, locationPolicy } from '../../../office/helpdesk-location-resolver.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-OFFICE-HELPDESK-LOCATION-RESOLVE-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event(_name: string, event: unknown) { events.push(event); } } } as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect(Object.keys(events[0] as object).sort()).toEqual(['devices', 'groups', 'kind']);
});

test('scope mismatch and ledger loss fail closed', async () => {
  const request = { scope: 'fixture-org', sentence: 'west lab' };
  for (const readGroups of [async () => ({ scope: 'fixture-other', groups: [] }), async () => { throw Error('offline'); }])
    expect(await resolveHelpdeskLocation(request, { readGroups }, () => {}))
      .toEqual({ kind: 'needs-human', reason: 'ledger-unavailable' });
});

test('empty and oversized sentences do not read the ledger', async () => {
  for (const sentence of ['', 'x'.repeat(locationPolicy().maxSentenceChars + 1)]) {
    let reads = 0;
    const result = await resolveHelpdeskLocation({ scope: 'fixture-org', sentence }, {
      async readGroups(scope) { reads++; return { scope, groups: [] }; },
    }, () => {});
    expect(result).toEqual({ kind: 'needs-human', reason: 'invalid-input' });
    expect(reads).toBe(0);
  }
});

test('tags match whole phrases, aliases work, and membership deduplicates', async () => {
  const ledger = { async readGroups(scope: string) { return { scope, groups: [
    { id: 'fixture-group', tags: ['lab', 'western room'], deviceIds: ['fixture-device', 'fixture-device'] },
  ] }; } };
  expect((await resolveHelpdeskLocation({ scope: 'fixture-org', sentence: 'check collaboration' }, ledger, () => {})).kind).toBe('pick-card');
  expect(await resolveHelpdeskLocation({ scope: 'fixture-org', sentence: 'Check the western room!' }, ledger, () => {}))
    .toEqual({ kind: 'resolved', deviceIds: ['fixture-device'], groupIds: ['fixture-group'] });
});
