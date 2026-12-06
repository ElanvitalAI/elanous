import { expect, test } from 'bun:test';
import { runSessionListScene } from './desktop-session-list';

test('DESKTOP-SESSION-LIST shows both session kinds with badges and status in recent-activity order', () => {
  const recorder = { event() {} };
  expect(runSessionListScene(recorder)).toEqual({ ok: true });
});
