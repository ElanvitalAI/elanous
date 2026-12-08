// DESKTOP-OPEN-SITE-SIDE-BROWSER — «open/show this site» is the person's request to see it; lookups stay research.
import { expect, test } from 'bun:test';
import { isBrowserOpenRequest, isOnSite, requestedSiteHost } from './browser-open-intent.js';
import { orchestrationSkipReason } from './orchestration-route.js';
import { withPersonAskedBrowserShow } from './run-core-turn.js';

const OPEN = ['apple.com 사이트 열어줘', 'open apple.com', '애플 홈페이지 보여줘', 'https://www.apple.com 열어', 'naver.com 들어가줘', 'Go to github.com', '네이버 사이트 띄워줘'];
const NOT_OPEN = ['애플 신제품 찾아줘', 'apple.com 에 대해 알아봐줘', 'config.ts 열어줘', 'notes.md 열어줘', 'deploy.sh 열어줘', '3페이지 보여줘', '애플 주가 알려줘', 'open apple.com and summarize the keynote', '이 파일 열어줘', ''];

test('open/show a site → browser open request', () => {
  for (const line of OPEN) expect([line, isBrowserOpenRequest(line)]).toEqual([line, true]);
});

test('lookups, files and page numbers are not', () => {
  for (const line of NOT_OPEN) expect([line, isBrowserOpenRequest(line)]).toEqual([line, false]);
});

test('the named site and whether an open is on it', () => {
  expect(requestedSiteHost('apple.com 사이트 열어줘')).toBe('apple.com');
  expect(requestedSiteHost('open https://www.apple.com.')).toBe('apple.com');
  expect(requestedSiteHost('애플 홈페이지 보여줘')).toBeUndefined();
  expect(isOnSite('https://www.apple.com/', 'apple.com')).toBe(true);
  expect(isOnSite('apple.com', 'apple.com')).toBe(true);
  expect(isOnSite('https://support.apple.com/kb', 'apple.com')).toBe(true);
  expect(isOnSite('https://notapple.com/', 'apple.com')).toBe(false);
  expect(isOnSite('https://www.google.com/search?q=apple', 'apple.com')).toBe(false);
});

test('route: skips research only with desktop_browser_open in the pool', () => {
  const coord = new Set(['OP']);
  expect(orchestrationSkipReason('apple.com 사이트 열어줘', null, ['WebSearch', 'desktop_browser_open'], coord)).toBe('browser-open-request');
  expect(orchestrationSkipReason('apple.com 사이트 열어줘', null, ['WebSearch'], coord)).toBeNull();
  expect(orchestrationSkipReason('애플 신제품 찾아줘', null, ['WebSearch', 'desktop_browser_open'], coord)).toBeNull();
});

test('show: true only on a person-asked open, never overriding the call', () => {
  const call = (name: string, args: Record<string, unknown>, line: string): Record<string, unknown> => withPersonAskedBrowserShow(name, args, line);
  expect(call('desktop_browser_open', { url: 'apple.com' }, 'apple.com 사이트 열어줘')).toEqual({ url: 'apple.com', show: true });
  expect(call('desktop_browser_open', { url: 'apple.com' }, '애플 신제품 찾아줘')).toEqual({ url: 'apple.com' });
  expect(call('desktop_browser_open', { url: 'apple.com', show: false }, 'open apple.com')).toEqual({ url: 'apple.com', show: false });
  expect(call('desktop_browser_open', { url: 'https://www.google.com/search?q=apple' }, 'apple.com 사이트 열어줘')).toEqual({ url: 'https://www.google.com/search?q=apple' });
  // No named site: never injected (the model decides) — a lookup page cannot be shown by the core.
  expect(call('desktop_browser_open', { url: 'https://example.com/' }, '애플 홈페이지 보여줘')).toEqual({ url: 'https://example.com/' });
  expect(call('desktop_browser_open', { url: 'https://www.apple.com/', show: true }, '애플 홈페이지 보여줘')).toEqual({ url: 'https://www.apple.com/', show: true });
  expect(call('desktop_browser_open', { url: 'https://www.google.com/search?q=애플' }, '애플 홈페이지 보여줘')).toEqual({ url: 'https://www.google.com/search?q=애플' });
  expect(call('desktop_browser_click', { selector: 'a' }, 'open apple.com')).toEqual({ selector: 'a' });
});
