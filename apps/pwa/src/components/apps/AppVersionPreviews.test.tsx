import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppVersionPreviews } from './AppVersionPreviews';
import type { InstantApp } from '../../lib/instant-app';

test('lists each preview as a version-specific link without listing published versions', () => {
  const html = renderToStaticMarkup(createElement(AppVersionPreviews, { slug: 'my app', versions: [
    { n: 1, at: '', sha: 'a' }, { n: 2, at: '', sha: 'b', preview: true, base: 1 }, { n: 3, at: '', sha: 'c', preview: true, base: 1 },
  ] }));
  expect(html).toContain('app=my%20app&amp;version=2');
  expect(html).toContain('app=my%20app&amp;version=3');
  expect(html).not.toContain('version=1');
  expect(renderToStaticMarkup(createElement(AppVersionPreviews, { slug: 'app', versions: [] }))).toBe('');
});

test('accepts view versions without storage metadata and shows a preview base when present', () => {
  const response = [{ n: 2, at: '', preview: true, base: 1 }];
  const versions: InstantApp['versions'] = response;
  const html = renderToStaticMarkup(createElement(AppVersionPreviews, { slug: 'notes', versions }));
  expect(html).toContain('app=notes&amp;version=2');
  expect(html).toContain('based on v1');
});
