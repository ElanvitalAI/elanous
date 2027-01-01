// ELAN-ASK-RUN-47D18494-970B-45D5-9D12-0C2F877891E0-3 — CONDUCTOR-BAR-KOREAN
// Real: ConductorBar + conductorPolicy + stateWord + screen-words.
// Fake: linkedom window, navigator.language.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseHTML } from 'linkedom';
import { ConductorBar } from '../../../../apps/pwa/src/components/cells/ConductorBar';
import { conductorPolicy, stateWord, type ConductorContext } from '../../../../apps/pwa/src/lib/conductor-view';
import { screenWords } from '../../../../apps/pwa/src/lib/screen-words';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = pwa('react');
const { createRoot } = pwa('react-dom/client');

type Locale = 'ko-KR' | 'en-US';

const CONTEXT: ConductorContext = {
  rows: [
    { id: 'c1', terminalId: 't1', body: 'claude', state: 'needs-approval', lastLine: 'Approve?' },
    { id: 'c2', terminalId: 't2', body: 'codex', state: 'needs-reply', lastLine: 'Reply?' },
    { id: 'c3', terminalId: 't3', body: 'agy', state: 'error-loop', lastLine: 'Loop' },
    { id: 'c4', terminalId: 't4', body: 'eln', state: 'running', lastLine: 'Run' },
    { id: 'c5', terminalId: 't5', body: 'shell', state: 'idle', lastLine: '$' },
    { id: 'c6', terminalId: 't6', body: 'claude', state: 'done', lastLine: 'Done' },
    { id: 'c7', terminalId: 't7', body: 'codex', state: 'unknown', lastLine: '' },
  ],
  more: 2,
};

async function renderBar(locale: Locale) {
  const keys = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const put = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  put('IS_REACT_ACT_ENVIRONMENT', true);
  put('window', window);
  put('document', window.document);
  put('HTMLElement', window.HTMLElement);
  put('Node', window.Node);
  put('Event', window.Event);
  put('CustomEvent', window.CustomEvent);
  put('navigator', { language: locale, userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel' });

  const host = window.document.getElementById('root')!;
  const root = createRoot(host);
  const emptyNoteText = conductorPolicy().emptyNote;

  try {
    await act(async () => {
      root.render(createElement(ConductorBar, {
        view: 'conductor',
        context: CONTEXT,
        emptyNote: emptyNoteText,
        write: async () => ({ state: 'sent' as const }),
        onFocus: () => undefined,
        onNote: () => undefined,
      }));
    });

    const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
    const label = norm(host.querySelector('[data-el="conductor-label"]')?.textContent);
    const count = norm(host.querySelector('[data-el="conductor-label"] + span')?.textContent);
    const listLabel = host.querySelector('ul')?.getAttribute('aria-label') ?? null;
    const cells = [...host.querySelectorAll('[data-el="conductor-cell"]')].map((el) => norm(el.textContent));
    const more = norm(host.querySelector('[data-el="conductor-more"]')?.textContent);
    const input = host.querySelector('[data-el="conductor-line"]');
    const inputLabel = input?.getAttribute('aria-label') ?? null;
    const placeholder = input?.getAttribute('placeholder') ?? null;
    const sendText = norm(host.querySelector('[data-el="conductor-send"]')?.textContent);
    const summaryText = norm(host.querySelector('[data-el="conductor-summary"]')?.textContent);
    const suggestText = norm(host.querySelector('[data-el="conductor-suggest"]')?.textContent);

    await act(async () => {
      (host.querySelector('[data-el="conductor-suggest"]') as HTMLButtonElement).click();
    });
    const suggestionText = norm(host.querySelector('[data-el="conductor-suggestion"]')?.textContent);

    await act(async () => {
      root.render(createElement(ConductorBar, {
        view: 'conductor',
        context: { rows: [], more: 0 },
        emptyNote: emptyNoteText,
        write: async () => ({ state: 'sent' as const }),
        onFocus: () => undefined,
        onNote: () => undefined,
      }));
    });
    const emptyNote = norm(host.querySelector('[data-el="conductor-empty"]')?.textContent);

    return {
      label,
      count,
      listLabel,
      cells,
      more,
      inputLabel,
      placeholder,
      sendText,
      summaryText,
      suggestText,
      suggestionText,
      emptyNote,
    };
  } finally {
    await act(async () => { root.unmount(); });
    const g = globalThis as Record<string, unknown>;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete g[key];
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONDUCTOR-BAR-KOREAN',
    title: 'ConductorBar and stateWord render Korean labels and placeholders while English stays unchanged',
    async run(ctx) {
      const ko = await renderBar('ko-KR');
      const en = await renderBar('en-US');

      assert.equal(ko.label, '지휘');
      assert.equal(ko.count, '칸 9개');
      assert.equal(ko.listLabel, '지휘하는 칸');
      assert.deepEqual(ko.cells, [
        'claude · 승인 기다림',
        'codex · 답을 기다림',
        'agy · 같은 자리를 맴돎',
        'eln · 진행 중',
        'shell · 쉬는 중',
        'claude · 끝남',
        'codex · 알 수 없음',
      ]);
      assert.equal(ko.more, '2개 더');
      assert.equal(ko.inputLabel, '고른 칸에 보낼 한 줄');
      assert.equal(ko.placeholder, '고른 칸에 보낼 한 줄');
      assert.equal(ko.sendText, '보내기');
      assert.equal(ko.summaryText, '요약');
      assert.equal(ko.suggestText, '다음 칸 추천');
      assert.equal(ko.suggestionText, 'claude · 승인 기다림 보기 →');
      assert.equal(ko.emptyNote, '터미널 칸을 열면 여기서 지휘할 수 있습니다.');

      assert.equal(en.label, 'Conductor');
      assert.equal(en.count, '9 cells');
      assert.equal(en.listLabel, 'Conducted cells');
      assert.deepEqual(en.cells, [
        'claude · Waiting for approval',
        'codex · Waiting for you',
        'agy · Stuck in a loop',
        'eln · Running',
        'shell · Idle',
        'claude · Done',
        'codex · Unknown',
      ]);
      assert.equal(en.more, '+2 more');
      assert.equal(en.inputLabel, 'Line for the chosen cells');
      assert.equal(en.placeholder, 'A line for the chosen cells');
      assert.equal(en.sendText, 'Send');
      assert.equal(en.summaryText, 'Summary');
      assert.equal(en.suggestText, 'Suggest');
      assert.equal(en.suggestionText, 'Look at claude · Waiting for approval →');
      assert.equal(en.emptyNote, 'Open a terminal cell to conduct it from here.');

      const states = ['needs-approval', 'asks-update', 'needs-reply', 'error-loop', 'running', 'idle', 'done', 'unknown'] as const;
      assert.deepEqual(states.map((s) => screenWords(stateWord(s), true)), [
        '승인 기다림',
        '업데이트를 물어봐요',
        '답을 기다림',
        '같은 자리를 맴돎',
        '진행 중',
        '쉬는 중',
        '끝남',
        '알 수 없음',
      ]);
      assert.deepEqual(states.map((s) => screenWords(stateWord(s), false)), [
        'Waiting for approval',
        'Asks about its update',
        'Waiting for you',
        'Stuck in a loop',
        'Running',
        'Idle',
        'Done',
        'Unknown',
      ]);

      ctx.recorder.event('conductor-bar-korean', { ko, en });
      return { ok: true };
    },
  },
];
