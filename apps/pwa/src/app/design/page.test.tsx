import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DESIGN_START_CARDS, DesignHomeView, boardTitleFromPrompt, localDay, newCanvasInput } from '@/components/design/DesignHome';
import { validateDesignBoard } from '../../../../desktop/src/design/design-model';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import DesignBoardPage from './board/page';
import DesignCheckPage from '../design-check/page';
import DesignPage from './page';

const row = (id: string, title: string, updatedAt: string) => ({ id, projectId: 'p', title, device: 'web' as const, stepCount: 2, frameCount: 1, updatedAt });

test('/design is the Design home: title · start in words · five start cards · recent · Canvas/Board/Check tabs', () => {
  const html = renderToStaticMarkup(createElement(DesignPage));
  expect(html).toContain('data-el="design.home"');
  expect(html).toContain('무엇을 만들까요?');
  expect(html).toContain('data-el="design.home.prompt.input"');
  for (const card of DESIGN_START_CARDS) expect(html).toContain(`data-el="design.home.start.${card.id}"`);
  expect(DESIGN_START_CARDS.length).toBe(5);
  expect(html).toMatch(/data-el="design\.tabs\.canvas" aria-current="page"[^>]*>Canvas<\/a>/);
  expect(html).toMatch(/data-el="design\.tabs\.board"[^>]*>Board<\/a>/);
  expect(html).toContain('href="/design/board"');
  expect(html).toContain('href="/design-check"');
  expect(html).toContain('Design system');
  // Without a daemon the recent list is an honest empty line, not an error page.
  expect(html).toContain('data-reason="offline"');
});

test('cards not built yet say «곧» and are inert; New board is live', () => {
  const html = renderToStaticMarkup(createElement(DesignHomeView, { boards: [], reason: null }));
  for (const card of DESIGN_START_CARDS) {
    expect(html.includes(`data-el="design.home.start.${card.id}.soon"`)).toBe(!card.ready);
  }
  expect(DESIGN_START_CARDS.filter((c) => c.ready).map((c) => c.id)).toEqual(['canvas', 'board', 'clone']);
  expect(html).toContain('data-el="design.home.recent.empty" data-reason="none"');
});

test('recent projects are cards that open the board screen', () => {
  const html = renderToStaticMarkup(createElement(DesignHomeView, {
    boards: [row('b2', 'Checkout', '2026-12-12T01:00:00.000Z'), row('b1', 'Sign up', '2026-12-11T01:00:00.000Z')], reason: null,
  }));
  expect(html).toContain('href="/design/board?id=b2"');
  expect(html).toContain('data-el="design.home.recent.b1"');
  expect([...html.matchAll(/data-el="design\.home\.recent\.(b\d)"/g)].map((m) => m[1])).toEqual(['b2', 'b1']);
  expect(html).not.toContain('design.home.recent.empty');
});

test('English words and the no-project reason line', () => {
  const html = renderToStaticMarkup(createElement(DesignHomeView, { lang: 'en', boards: [], reason: 'no-repository' }));
  expect(html).toContain('What shall we make?');
  expect(html).toContain('data-reason="no-repository"');
  expect(boardTitleFromPrompt('  booking   app\nflow ')).toBe('booking app flow');
  expect(boardTitleFromPrompt('x'.repeat(80)).length).toBe(60);
});

test('DESIGN-PROJECT-SOURCE-ONE-1213 — no project folder: plain words and ONE «폴더 열기» button, never a config key', () => {
  for (const lang of ['ko', 'en'] as const) {
    for (const reason of ['no-repository', 'no-directory'] as const) {
      const html = renderToStaticMarkup(createElement(DesignHomeView, { lang, boards: [], reason, onOpenFolder: () => {} }));
      expect(html).not.toContain('harness.defaultRepo');
      expect(html).not.toMatch(/defaultRepo|harness\./u);
      expect(html.match(/data-el="design\.home\.open-folder"/gu)?.length).toBe(1);
      expect(html).toContain(lang === 'ko' ? '폴더 열기' : 'Open Folder');
      // Nowhere to save yet: starting is off until a folder is open (the button is the way in).
      expect(html).toMatch(/data-el="design\.home\.start\.canvas"[^>]*disabled=""/u);
    }
  }
  // Outside the desktop app (no picker) the line says where a folder can be opened — no dead button.
  const web = renderToStaticMarkup(createElement(DesignHomeView, { boards: [], reason: 'no-repository' }));
  expect(web).not.toContain('data-el="design.home.open-folder"');
  expect(web).toContain('data-el="design.home.open-folder.app-only"');
  // A project with no boards yet, or a reachable daemon problem, is not a «open a folder» case.
  for (const reason of [null, 'unreadable', 'offline'] as const) {
    expect(renderToStaticMarkup(createElement(DesignHomeView, { boards: [], reason, onOpenFolder: () => {} }))).not.toContain('design.home.open-folder');
  }
  const failed = renderToStaticMarkup(createElement(DesignHomeView, { boards: [], reason: 'no-repository', onOpenFolder: () => {}, openFolderError: 'Could not open /x as a project.' }));
  expect(failed).toContain('data-el="design.home.open-folder.error"');
});

test('/design/board without an ID lets users choose a board from the active project', () => {
  const html = renderToStaticMarkup(createElement(SearchParamsContext.Provider, {
    value: new URLSearchParams(),
  }, createElement(DesignBoardPage)));
  expect(html).toMatch(/data-el="design\.tabs\.board" aria-current="page"[^>]*>Board<\/a>/);
  expect(html).toContain('data-el="design.home.recent"');
});

test('/design-check is the Check tab (tabs lead back to Canvas)', () => {
  const html = renderToStaticMarkup(createElement(DesignCheckPage));
  expect(html).toContain('data-el="design.tabs.check" aria-current="page"');
  expect(html).toContain('href="/design"');
  expect(html).not.toContain('href="/apps"');
});

test('recent dates are the viewer\'s local day; «새 캔버스» makes a board with one linked screen', () => {
  const at = new Date(2026, 11, 12, 0, 30); // local midnight + 30 min — a UTC slice would often say the 11th
  expect(localDay(at.toISOString())).toBe('2026-12-12');
  expect(localDay('not a date')).toBe('not a date');
  const html = renderToStaticMarkup(createElement(DesignHomeView, { boards: [row('b1', 'A', at.toISOString())], reason: null }));
  expect(html).toContain('2026-12-12');
  const input = newCanvasInput('새 캔버스');
  expect(input.steps.map((s) => [s.id, s.frameId])).toEqual([['screen-1', 'frame-1']]);
  expect(input.frames.map((f) => [f.id, f.stepId])).toEqual([['frame-1', 'screen-1']]);
  expect(validateDesignBoard({ schema: 1, id: 'c', projectId: 'p', activeDevice: 'web', themeTokens: {}, components: {}, updatedAt: at.toISOString(), ...input }).ok).toBe(true);
});

test('no daemon: the prompt and the start cards are disabled and the reason line says offline', () => {
  const html = renderToStaticMarkup(createElement(DesignHomeView, { boards: [], reason: 'offline', offline: true }));
  expect(html).toMatch(/data-el="design\.home\.prompt\.input"[^>]*disabled/);
  expect(html).toMatch(/data-el="design\.home\.start\.board"[^>]*disabled/);
  expect(html).toMatch(/data-el="design\.home\.start\.canvas"[^>]*disabled/);
  expect(html).toContain('data-reason="offline"');
});
