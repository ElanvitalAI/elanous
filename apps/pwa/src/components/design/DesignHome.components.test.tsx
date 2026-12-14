// DESIGN-ELEMENT-MENU-COMPONENT — the Design home lists the project's saved components (browser element menu «Save Component»).
import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DesignHomeView, loadDesignHomeState } from './DesignHome';

test('the home lists saved project components from /v1/design/boards and hides the block when there are none', async () => {
  const client = {
    fetchResponse: async () => new Response(JSON.stringify({
      ok: true, repoRoot: '/p', reason: null, boards: [],
      components: [{ id: 'c1', name: 'Book a room', layerCount: 1 }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  };
  const state = await loadDesignHomeState(client);
  expect(state.components).toEqual([{ id: 'c1', name: 'Book a room', layerCount: 1 }]);
  const html = renderToStaticMarkup(createElement(DesignHomeView, { lang: 'en', boards: state.boards, components: state.components, reason: state.reason }));
  expect(html).toContain('data-el="design.home.components.c1"');
  expect(html).toContain('Book a room');
  expect(html).toContain('Project components');
  const empty = renderToStaticMarkup(createElement(DesignHomeView, { lang: 'en', boards: [], reason: null }));
  expect(empty).not.toContain('data-el="design.home.components"');
});
