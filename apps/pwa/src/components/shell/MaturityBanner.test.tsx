import { afterAll, expect, mock, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { screenWords } from '@/lib/screen-words';
import * as realNavigation from 'next/navigation';

let pathname = '/settings';
const originalNavigation = { ...realNavigation };
mock.module('next/navigation', () => ({ ...originalNavigation, usePathname: () => pathname }));
const { MaturityBanner } = await import('./MaturityBanner');
afterAll(() => mock.module('next/navigation', () => originalNavigation));

test('current beta routes show a small chip that takes no row, while stable and retired routes show nothing', () => {
  const text = () => renderToStaticMarkup(<MaturityBanner />);
  pathname = '/settings';
  for (const said of ['>Beta</span>', 'title="Beta: how it looks and works may change."', 'class="relative h-0"']) expect(text()).toContain(said);
  expect(screenWords('Beta: how it looks and works may change.', true)).toBe('베타 — 화면과 동작이 바뀔 수 있습니다.');
  pathname = '/vault/';
  expect(text()).toContain('>Beta</span>');
  for (const route of ['/chat', '/inside', '/app/inside/', '/morning']) {
    pathname = route;
    expect(text()).toBe('');
  }
});
