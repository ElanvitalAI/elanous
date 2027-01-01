// ELAN-ASK-RUN-47D18494-970B-45D5-9D12-0C2F877891E0-3 — ConductorBar labels, placeholders, cell counts, and conductor-view stateWord values
// speak Korean in the Korean app while keeping existing English strings in the English app.
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { ConductorBar } from './ConductorBar';
import { conductorPolicy, stateWord, type ConductorContext } from '@/lib/conductor-view';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { screenWords } from '@/lib/screen-words';
import { teamLineStands } from '@/lib/team-line-shown';

type Locale = 'ko-KR' | 'en-US';

const ALL_STATES_CONTEXT: ConductorContext = {
  rows: [
    { id: 'c1', terminalId: 't1', body: 'claude', state: 'needs-approval', lastLine: 'Approve?' },
    { id: 'c2', terminalId: 't2', body: 'codex', state: 'needs-reply', lastLine: 'Your turn' },
    { id: 'c3', terminalId: 't3', body: 'agy', state: 'error-loop', lastLine: 'Retry' },
    { id: 'c4', terminalId: 't4', body: 'eln', state: 'running', lastLine: 'Building' },
    { id: 'c5', terminalId: 't5', body: 'shell', state: 'idle', lastLine: '$' },
    { id: 'c6', terminalId: 't6', body: 'claude', state: 'done', lastLine: 'Exit 0' },
    { id: 'c7', terminalId: 't7', body: 'codex', state: 'unknown', lastLine: '' },
  ],
  more: 2,
};

interface RenderedConductor {
  readonly label: string;
  readonly count: string;
  readonly listLabel: string | null;
  readonly cells: readonly string[];
  readonly more: string | null;
  readonly inputLabel: string | null;
  readonly placeholder: string | null;
  readonly sendText: string;
  readonly summaryText: string;
  readonly suggestText: string;
  readonly suggestionText: string | null;
  readonly summaryNote: string;
  readonly emptyNote: string;
}

async function renderConductorBar(locale: Locale): Promise<RenderedConductor> {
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
  const notes: string[] = [];
  const emptyNoteText = conductorPolicy().emptyNote;

  try {
    await act(async () => {
      root.render(createElement(ConductorBar, {
        view: 'conductor',
        context: ALL_STATES_CONTEXT,
        emptyNote: emptyNoteText,
        write: async () => ({ state: 'sent' as const }),
        onFocus: () => undefined,
        onNote: (text: string) => { notes.push(text); },
      }));
    });

    const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
    const label = norm(host.querySelector('[data-el="conductor-label"]')?.textContent);
    const count = norm(host.querySelector('[data-el="conductor-label"] + span')?.textContent);
    const listLabel = host.querySelector('ul')?.getAttribute('aria-label') ?? null;
    const cells = [...host.querySelectorAll('[data-el="conductor-cell"]')].map((el) => norm(el.textContent));
    const more = host.querySelector('[data-el="conductor-more"]')?.textContent ? norm(host.querySelector('[data-el="conductor-more"]')?.textContent) : null;
    const input = host.querySelector('[data-el="conductor-line"]');
    const inputLabel = input?.getAttribute('aria-label') ?? null;
    const placeholder = input?.getAttribute('placeholder') ?? null;
    const sendText = norm(host.querySelector('[data-el="conductor-send"]')?.textContent);
    const summaryText = norm(host.querySelector('[data-el="conductor-summary"]')?.textContent);
    const suggestText = norm(host.querySelector('[data-el="conductor-suggest"]')?.textContent);

    await act(async () => {
      (host.querySelector('[data-el="conductor-suggest"]') as HTMLButtonElement).click();
    });
    const suggestionText = host.querySelector('[data-el="conductor-suggestion"]')?.textContent
      ? norm(host.querySelector('[data-el="conductor-suggestion"]')?.textContent)
      : null;

    await act(async () => {
      (host.querySelector('[data-el="conductor-summary"]') as HTMLButtonElement).click();
    });
    const summaryNote = notes[notes.length - 1] ?? '';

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
      summaryNote,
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

describe('ConductorBar and stateWord localization', () => {
  test('displays Korean labels, placeholders, cell counts, and stateWord values in ko-KR', async () => {
    const ko = await renderConductorBar('ko-KR');

    expect(ko.label).toBe('지휘');
    expect(ko.count).toBe('칸 9개');
    expect(ko.listLabel).toBe('지휘하는 칸');
    expect(ko.cells).toEqual([
      'claude · 승인 기다림',
      'codex · 답을 기다림',
      'agy · 같은 자리를 맴돎',
      'eln · 진행 중',
      'shell · 쉬는 중',
      'claude · 끝남',
      'codex · 알 수 없음',
    ]);
    expect(ko.more).toBe('2개 더');
    expect(ko.inputLabel).toBe('고른 칸에 보낼 한 줄');
    expect(ko.placeholder).toBe('고른 칸에 보낼 한 줄');
    expect(ko.sendText).toBe('보내기');
    expect(ko.summaryText).toBe('요약');
    expect(ko.suggestText).toBe('다음 칸 추천');
    expect(ko.suggestionText).toBe('claude · 승인 기다림 보기 →');
    expect(ko.summaryNote).toContain('claude · 승인 기다림 · Approve?');
    expect(ko.summaryNote).toContain('2개 더');
    expect(ko.emptyNote).toBe('터미널 칸을 열면 여기서 지휘할 수 있습니다.');
  });

  test('keeps existing English strings in en-US', async () => {
    const en = await renderConductorBar('en-US');

    expect(en.label).toBe('Conductor');
    expect(en.count).toBe('9 cells');
    expect(en.listLabel).toBe('Conducted cells');
    expect(en.cells).toEqual([
      'claude · Waiting for approval',
      'codex · Waiting for you',
      'agy · Stuck in a loop',
      'eln · Running',
      'shell · Idle',
      'claude · Done',
      'codex · Unknown',
    ]);
    expect(en.more).toBe('+2 more');
    expect(en.inputLabel).toBe('Line for the chosen cells');
    expect(en.placeholder).toBe('A line for the chosen cells');
    expect(en.sendText).toBe('Send');
    expect(en.summaryText).toBe('Summary');
    expect(en.suggestText).toBe('Suggest');
    expect(en.suggestionText).toBe('Look at claude · Waiting for approval →');
    expect(en.summaryNote).toContain('claude · Waiting for approval · Approve?');
    expect(en.summaryNote).toContain('+2 more');
    expect(en.emptyNote).toBe('Open a terminal cell to conduct it from here.');
  });

  test('maps every stateWord value to Korean and English', () => {
    const states = ['needs-approval', 'asks-update', 'needs-reply', 'error-loop', 'running', 'idle', 'done', 'unknown'] as const;
    expect(states.map((s) => screenWords(stateWord(s), true))).toEqual([
      '승인 기다림',
      '업데이트를 물어봐요',
      '답을 기다림',
      '같은 자리를 맴돎',
      '진행 중',
      '쉬는 중',
      '끝남',
      '알 수 없음',
    ]);
    expect(states.map((s) => screenWords(stateWord(s), false))).toEqual([
      'Waiting for approval',
      'Asks about its update',
      'Waiting for you',
      'Stuck in a loop',
      'Running',
      'Idle',
      'Done',
      'Unknown',
    ]);
  });
});

test('while the line of a team stands the bar steps back, unless the person is using it, and it comes back as it was', async () => {
  const flag = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let bar: ReactTestRenderer | undefined, takeBack = () => {};
  const shown = () => bar!.root.findAllByProps({ 'data-el': 'conductor-view' }).length;
  const change = (el: 'conductor-line' | 'checkbox', target: object) => act(async () => { bar!.root.findAllByType('input').find((row) => row.props['data-el'] === el || row.props.type === el)!.props.onChange({ currentTarget: target }); });
  try {
    await act(async () => { bar = create(createElement(ConductorBar, { view: 'conductor', context: ALL_STATES_CONTEXT, emptyNote: '', write: async () => ({ state: 'sent' as const }), onFocus() {}, onNote() {} })); });
    expect(shown()).toBe(1);
    await act(async () => { takeBack = teamLineStands(); });
    expect(shown()).toBe(0);
    await act(async () => { takeBack(); });
    await change('conductor-line', { value: 'run the tests' });
    await act(async () => { takeBack = teamLineStands(); });
    expect(shown()).toBe(1);
    await act(async () => { takeBack(); });
    await change('conductor-line', { value: '' });
    await change('checkbox', { checked: false });
    await act(async () => { takeBack = teamLineStands(); });
    expect([shown(), bar!.root.findAllByProps({ type: 'checkbox' })[0]!.props.checked]).toEqual([1, false]);
  } finally {
    await act(async () => { takeBack(); bar?.unmount(); });
    if (flag) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', flag); else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  }
});
