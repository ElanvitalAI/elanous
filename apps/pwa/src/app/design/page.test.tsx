import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DESIGN_START_CARDS, DesignHomeView, boardTitleFromPrompt, localDay, newCanvasInput } from '@/components/design/DesignHome';
import { validateDesignBoard } from '../../../../desktop/src/design/design-model';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import DesignBoardPage from './board/page';
import DesignCheckPage from '../design-check/page';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import DesignPage from './page';
import { DesignHome } from '@/components/design/DesignHome';
import { screenWords } from '@/lib/screen-words';

const row = (id: string, title: string, updatedAt: string) => ({ id, projectId: 'p', title, device: 'web' as const, stepCount: 2, frameCount: 1, updatedAt });

test('/design opens on the Design home: title · start in words · start cards · documents · no Board or Check tab (the CEO 12-28)', () => {
  const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} } as never;
  const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router }, createElement(DesignPage)));
  expect(html).toContain('data-el="design.home"');
  expect(html).toContain('data-el="design.home.prompt.input"');
  for (const card of DESIGN_START_CARDS.filter((c) => c.ready)) expect(html).toContain(`data-el="design.home.start.${card.id}"`);
  expect(html).toContain('data-el="design.home.recent"');
  expect(html).not.toContain('design.tabs');
  expect(html).not.toContain('href="/design-check"');
  // Without a daemon the recent list is an honest empty line, not an error page.
  expect(html).toContain('data-reason="offline"');
});

test('a start card that is not there yet is not drawn; «New board» is no start card', () => {
  const html = renderToStaticMarkup(createElement(DesignHomeView, { boards: [], reason: null }));
  for (const card of DESIGN_START_CARDS) expect(html.includes(`data-el="design.home.start.${card.id}"`)).toBe(card.ready);
  expect(DESIGN_START_CARDS.filter((c) => c.ready).map((c) => c.id)).toEqual(['canvas', 'clone', 'copy']);
  expect(html).toContain('data-el="design.home.recent.empty" data-reason="none"');
});

test('recent projects are cards that open the drawing board', () => {
  const html = renderToStaticMarkup(createElement(DesignHomeView, {
    boards: [row('b2', 'Checkout', '2026-12-12T01:00:00.000Z'), row('b1', 'Sign up', '2026-12-11T01:00:00.000Z')], reason: null,
  }));
  expect(html).toContain('href="/design/studio?board=b2"');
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
      // Nowhere to save yet: a start card stays pressable and asks for a folder (start-without-folder.test.tsx).
      expect(html).not.toMatch(/data-el="design\.home\.start\.canvas"[^>]*disabled=""/u);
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
  expect(html).toContain('data-el="design.home"');
  expect(html).toContain('data-el="design.home.recent"');
});

test('/design-check still opens by its address, without tabs', () => {
  const html = renderToStaticMarkup(createElement(DesignCheckPage));
  expect(html).not.toContain('design.tabs');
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
  expect(html).toMatch(/data-el="design\.home\.start\.canvas"[^>]*disabled/);
  expect(html).toContain('data-reason="offline"');
});

test('the Design home speaks the language of the person: English on an English device, Korean on a Korean one', () => {
  const app = (props: { lang?: 'ko' | 'en' }) => renderToStaticMarkup(createElement(DesignHome, props));
  // The page is built in English and the browser switches it (useKorean), so without a language it holds no Korean.
  expect(app({})).toContain('What shall we make?');
  expect(app({})).not.toMatch(/[가-힣]/u);
  expect(app({ lang: 'ko' })).toContain('무엇을 만들까요?');
  expect(screenWords('thumbnail', true)).toBe('썸네일');
});

test('a drawing without an AI says what to do next and leads there', () => {
  const html = renderToStaticMarkup(createElement(DesignHomeView, { lang: 'ko', boards: [], reason: null, create: { state: 'done', id: 'b', title: '꽃집', href: '/design/board?id=b', empty: true } }));
  expect(html).toContain('data-el="design.home.connect-ai"');
  expect(html).toContain('href="/setup"');
  expect(html).toContain('AI 연결하기');
});
