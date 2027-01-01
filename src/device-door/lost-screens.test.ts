import { expect, test } from 'bun:test';
import { createLostScreens, lostScreens } from './lost-screens.js';

test('losses aggregate once, ended devices disappear, and ordinary days stay quiet', () => {
  const notices: string[] = [], lost = lostScreens((s) => notices.push(s));
  lost.connected('a'); lost.connected('b'); lost.connected('c');
  lost.gone('a', 'Bar', 1000); lost.tick(30999, true); expect(notices).toEqual([]);
  lost.tick(31000, true); lost.tick(60000, true); expect(notices).toEqual(['Bar has disconnected.']);
  lost.connected('a'); expect(lost.asks()).toEqual([]);
  lost.gone('b', 'TV', 61000); lost.ended('b'); lost.tick(92000, true); expect(notices).toHaveLength(1);
  lost.gone('a', 'Bar', 100000); lost.gone('c', 'Hall', 100000); lost.tick(130000, false); expect(notices).toHaveLength(1);
  lost.tick(130000, true); lost.tick(180000, true); expect(notices).toEqual(['Bar has disconnected.', '모든 화면이 끊겼습니다']);
});

test('a connected device is reported once after half a minute and clears when back', () => {
  let now = 0;
  const lost = createLostScreens(() => now);
  const devices = [{ id: 'bar', name: '바 쪽 태블릿' }, { id: 'host', name: '호스트' }];
  lost.connected('bar'); lost.connected('host'); lost.disconnected('bar');
  now = 29_999; expect(lost.notices(true, devices)).toEqual([]); // not-policy: just before the boundary
  now = 30_000; expect(lost.notices(true, devices)).toEqual(['바 쪽 태블릿이 끊겼습니다']); // not-policy: the boundary
  expect(lost.notices(true, devices)).toEqual([]);
  expect(lost.lines(devices)).toEqual(['바 쪽 태블릿이 끊겼습니다']);
  lost.connected('bar'); expect(lost.lines(devices)).toEqual([]);
});

test('all lost devices are combined; ended and ordinary-day devices do not notify', () => {
  let now = 0;
  const lost = createLostScreens(() => now);
  const devices = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  lost.connected('a'); lost.connected('b'); lost.disconnected('a'); lost.disconnected('b');
  now = 30_000; // not-policy: the loss threshold
  expect(lost.notices(false, devices)).toEqual([]);
  expect(lost.notices(true, devices)).toEqual(['모든 화면이 끊겼습니다']);
  lost.ended('a'); lost.ended('b'); expect(lost.lines(devices)).toEqual([]);
});
