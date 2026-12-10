// ELANOUS-BROWSER-SUGGEST (대표 12-06 14:1x «주소창 자동완성·기록 검색») — sim scene over the REAL BrowserPane with the fake devices.
// Done-when: Typing in the address bar offers address-prefix matches first, then address parts, then title words — a bookmark ahead of a visit at the same rank.
// Done-when: The toolbar view grows over the page by exactly the list; the page itself does not move.
// Done-when: Going to a suggestion (or Esc · no match · empty text) closes the list and the toolbar returns to its height.
// Done-when: Words match anywhere (title or address); the agent's pages never appear (history is the person's).
import { join } from 'node:path';
import { addressSuggestions } from '../../../../apps/desktop/src/browser-suggest.js';
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig, toolbarOf } from './fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-SUGGEST',
  title: 'Address bar suggestions from bookmarks and history while typing',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const r = rig(join(ctx.universeRoot, 'home-suggest'));
    const nav = (target: string) => toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, target);
    r.pane.openForPerson('https://github.com/elanous/agent');
    const page = r.views[1]!;
    void page.webContents.loadURL('https://news.example/github-story');
    void page.webContents.loadURL('https://docs.example/guide');
    await r.pane.agentAction('open', { url: 'https://github.com/agent-only' });
    r.pane['selectPersonTab'](0);
    void page.webContents.loadURL('https://gist.github.com/');
    nav('elanous-browser://bookmark');
    nav('elanous-browser://bookmarksclose');

    const pageBefore = { ...page.bounds! };
    const barBefore = toolbarOf(r).bounds!.height;
    nav('elanous-browser://suggest?u=git');
    const rows = (lastToolbarState(r, 'suggestions') as Array<{ url: string; kind: string }>);
    check('typing offers address-prefix pages first, then a part of the address (bookmarks ahead at the same rank), then words; never the agent\'s pages', rows.map((x) => `${x.kind}:${x.url}`),
      ['history:https://github.com/elanous/agent', 'bookmark:https://gist.github.com/', 'history:https://news.example/github-story']);
    check('the toolbar grows over the page by the list; the page does not move', {
      grew: toolbarOf(r).bounds!.height - barBefore, pageSame: JSON.stringify(page.bounds) === JSON.stringify(pageBefore),
    }, { grew: 98, pageSame: true });
    nav(`elanous-browser://go?u=${encodeURIComponent(rows[0]!.url)}`);
    check('going to a suggestion closes the list', { grew: toolbarOf(r).bounds!.height - barBefore, list: lastToolbarState(r, 'suggestions'), loaded: page.webContents.loads.at(-1) },
      { grew: 0, list: [], loaded: 'https://github.com/elanous/agent' });
    nav('elanous-browser://suggest?u=guide docs');
    check('words match anywhere (title or address)', (lastToolbarState(r, 'suggestions') as Array<{ url: string }>).map((x) => x.url), ['https://docs.example/guide']);
    // Anywhere in the address ranks above a title word: «hub» → github.com first.
    nav('elanous-browser://suggest?u=hub');
    check('a part of the address counts (bookmark first at the same rank)', (lastToolbarState(r, 'suggestions') as Array<{ url: string }>).map((x) => x.url).slice(0, 2), ['https://gist.github.com/', 'https://github.com/elanous/agent']);
    // The side tab opened while the list shows: the toolbar (which draws the list) stays on top.
    r.pane.toggleWorld();
    check('the list stays above the world drawer opened after it', r.mainRoot.children.at(-1) === toolbarOf(r), true);
    r.pane.toggleWorld();
    nav('elanous-browser://suggestclose');
    check('Esc / blur closes the list', toolbarOf(r).bounds!.height - barBefore, 0);
    nav('elanous-browser://suggest?u=zzzz');
    check('no match = no list, no growth', { list: lastToolbarState(r, 'suggestions'), grew: toolbarOf(r).bounds!.height - barBefore }, { list: [], grew: 0 });
    check('empty text offers nothing', addressSuggestions('  ', [{ url: 'https://a.example/', title: 'A' }], [], 8), []);
    check('the list keeps to the policy size', addressSuggestions('a', Array.from({ length: 30 }, (_, i) => ({ url: `https://a${i}.example/`, title: `A ${i}`, at: i })), [], 8).length, 8);

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
