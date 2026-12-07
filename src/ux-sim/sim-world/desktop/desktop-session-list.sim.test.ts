import { expect, test } from 'bun:test';
import { runSessionListReadRecoveryScene, runSessionListScene } from './desktop-session-list';

test('DESKTOP-SESSION-LIST shows both session kinds with badges and status in recent-activity order', () => {
  const recorder = { event() {} };
  expect(runSessionListScene(recorder)).toEqual({ ok: true });
});

test('DESKTOP-SESSION-LIST-READ-RECOVERY reports a failed read and clears it after an empty retry', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const outcome = await runSessionListReadRecoveryScene({
    event(name, data) { events.push({ name, data }); },
  });
  expect(outcome).toEqual({ ok: true });
  expect(events).toEqual([
    { name: 'desktop.session-list.read', data: { path: '/v1/sessions/store', unavailable: true } },
    { name: 'desktop.session-list.state', data: { error: true, count: 0 } },
    { name: 'desktop.session-list.read', data: { path: '/v1/sessions/store', unavailable: false } },
    { name: 'desktop.session-list.state', data: { error: false, count: 0 } },
  ]);
});
