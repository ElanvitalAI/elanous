import { expect, test } from 'bun:test';
import { simWorldScenarios } from './desktop-stage-follows-newest-run.js';
// CUSTOMER-NAME-SCRUB: the scene's project fixture id is an anonymous label now — the follow rule still opens the old run,
// moves to the newest one, stays there, and never falls back to an older run still marked live.
test('DESKTOP-STAGE-FOLLOWS-NEWEST-RUN: the chat stage follows the newest run of its project', async () => {
  const ev: unknown[] = [];
  const r = await simWorldScenarios[0]!.run({ recorder: { event: (_n: string, d: unknown) => ev.push(d) } } as never);
  expect(r).toEqual({ ok: true });
  expect(ev).toEqual([{ ok: true, opening: 'run-old', switched: 'run-new', stays: 'run-new', afterDone: null }]);
});
