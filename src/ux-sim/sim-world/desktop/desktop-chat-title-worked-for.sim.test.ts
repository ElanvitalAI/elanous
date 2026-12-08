import { expect, test } from 'bun:test';
import { simWorldScenarios } from './desktop-chat-title-worked-for.js';
test('DESKTOP-CHAT-TITLE-AND-WORKED-FOR: plain titles · Worked for counts the whole live turn', async () => {
  const ev: unknown[] = [];
  const r = await simWorldScenarios[0]!.run({ recorder: { event: (_n: string, d: unknown) => ev.push(d) } } as never);
  expect(r).toEqual({ ok: true });
});
