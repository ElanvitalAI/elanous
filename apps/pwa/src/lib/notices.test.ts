import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';
import { deviceKind, mayNotify, noticeLines, noticeWords } from './notices';

test('the words come in the language of the browser, with the name of the work', () => {
  expect(noticeWords('decision', false).title).toBe('Please decide');
  expect(noticeLines({ kind: 'answer_done', name: '전시 포스터', n: 1 }, true)).toEqual({ title: '답이 끝났어요', body: '전시 포스터' });
  expect(noticeLines({ kind: 'room_message', name: '가을 전시', n: 3 }, true).body).toBe('가을 전시 · 3번');
  expect(noticeLines({ kind: 'answer_done', name: '', n: 1 }, true).body).toBe('눌러서 확인하세요.');
  expect(noticeLines({ kind: 'of a newer Elanous', name: '', n: 1 }, true).title).toBe('Elanous');
});

test('the desktop app shows notices only after a press here; a browser that was allowed before keeps them', () => {
  expect(mayNotify({ permission: 'granted', pressed: null, app: true })).toBe(false);
  expect(mayNotify({ permission: 'granted', pressed: '1', app: true })).toBe(true);
  expect(mayNotify({ permission: 'granted', pressed: null, app: false })).toBe(true);
  expect(mayNotify({ permission: 'granted', pressed: '0', app: false })).toBe(false);
  expect(mayNotify({ permission: 'default', pressed: '1', app: false })).toBe(false);
  // The computer's own settings hold it back: the phone is called instead. An older app cannot say, and stays as it was.
  expect(mayNotify({ permission: 'granted', pressed: '1', app: true, system: 'refused' })).toBe(false);
  expect(mayNotify({ permission: 'granted', pressed: '1', app: true, system: 'unknown' })).toBe(true);
});

test('an iPad that calls itself a Mac is a phone', () => {
  // An iPad says it is a Mac; only its fingers tell.
  const touched = (fingers: number) => ({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: fingers });
  const ipad = touched(5), mac = touched(0);
  expect(deviceKind(ipad)).toBe('phone');
  expect(deviceKind(mac)).toBe('computer');
  expect(deviceKind({ userAgent: 'Mozilla/5.0 (Windows NT 10.0) Electron/38' })).toBe('computer');
});

test('no screen asks for notifications by itself; the question belongs to one press', () => {
  const root = join(import.meta.dir, '..');
  const asking = [...new Glob('**/*.{ts,tsx}').scanSync(root)].filter((file) => !file.includes('.test.') && readFileSync(join(root, file), 'utf8').includes('requestPermission('));
  expect(asking.sort()).toEqual(['app/rooms/page.tsx', 'components/notices/use-notices-here.ts', 'lib/web-push.ts']);
});
