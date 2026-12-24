import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DirectionCards } from './DirectionCards';
import type { DesignDirectionView } from '@/nexus/client';

test('renders a declared theme whose swatch has no background or foreground', () => {
  const direction: DesignDirectionView = {
    id: 'night', mood: 'Dark', isDark: true, isPastel: false,
    swatch: { text: '#eeeeee', accent: '#88c0d0', muted: '#4c566a' },
    source: 'theme', typography: null, category: null,
  };
  const html = renderToStaticMarkup(createElement(DirectionCards, {
    available: [direction], declared: 'night', pendingId: null, onPick: () => {},
  }));
  expect(html).toContain('data-direction="night"');
  expect(html).toContain('data-state="selected"');
  expect(html).toContain('background-color:#111111');
  expect(html).toContain('background-color:#eeeeee');
  expect(html).toContain('background-color:#88c0d0');
});
