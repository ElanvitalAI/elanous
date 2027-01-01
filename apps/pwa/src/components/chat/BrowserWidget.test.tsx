import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatMessageView } from './ChatMessage';
import { BrowserWidget } from './BrowserWidget';
import type { ChatBlock, ChatMessage } from '@/lib/chat-runtime';
import { BROWSER_SIDE_FLAG, browserFactsFromOutput, browserStepWords, browserWidget, CHAT_STOP_EVENT, durationWords, requestChatStop, sideBrowserOpen, workedForMs } from '@/lib/browser-activity';

const base = { id: 'm1', role: 'assistant' as const, timestamp: 0 };
const render = (message: ChatMessage) => renderToStaticMarkup(<ChatMessageView message={message} minimal />);
const summaryText = (html: string) => (html.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ?? '').replace(/<[^>]+>/g, '');

const tool = (id: string, name: string, status: 'running' | 'done' | 'error', startedAt: number, endedAt?: number, args?: Record<string, unknown>, browser?: Record<string, string>): ChatBlock => ({
  kind: 'tool_use', id, name, status, startedAt, ...(endedAt !== undefined ? { endedAt } : {}), ...(args ? { args } : {}), ...(browser ? { browser } : {}),
});

describe('DESKTOP-SIMPLE-MODE browser widget', () => {
  it('a turn without the browser has no widget (a simple answer stays a chat line)', () => {
    expect(browserWidget([tool('a', 'Read', 'done', 0, 1000)], false, 0)).toBeNull();
    const html = render({ ...base, text: 'Hello', finalTextStart: 0 });
    expect(html).not.toContain('data-elanous-browser-widget');
  });

  it('while a browser step runs: one live «Using browser · <step>» line, Stop, page title and URL', () => {
    const blocks = [
      tool('o', 'desktop_browser_open', 'done', 1000, 3000, { url: 'https://shop.example/item' }, { url: 'https://shop.example/item', title: 'Item — Shop' }),
      tool('c', 'desktop_browser_click', 'running', 4000, undefined, { selector: '#price' }),
    ];
    const w = browserWidget(blocks, true, 9000)!;
    expect({ live: w.live, step: w.step, title: w.title, url: w.url, steps: w.steps.length, elapsedMs: w.elapsedMs, sources: w.sources })
      .toEqual({ live: true, step: 'Click #price', title: 'Item — Shop', url: 'https://shop.example/item', steps: 2, elapsedMs: 8000, sources: ['https://shop.example/item'] });
    const html = render({ ...base, text: '', streaming: true, blocks });
    expect(html).toContain('data-elanous-browser-widget="card"');
    expect(html).toContain('data-live="true"');
    expect(html).toContain('Using browser · Click #price');
    expect(html).toContain('data-elanous-action="browser-widget-stop"');
    expect(html).toContain('data-elanous-action="browser-widget-open"');
  });

  it('after the turn the line clears to the last step, Stop goes, and the opened work says «Worked for Ns»', () => {
    const blocks = [
      tool('o', 'desktop_browser_open', 'done', 1000, 3000, { url: 'https://shop.example/' }, { url: 'https://shop.example/', title: 'Shop' }),
      tool('s', 'desktop_browser_screenshot', 'done', 3000, 58_000, {}, { capture: 'data:image/png;base64,AAAA' }),
    ];
    const html = render({ ...base, text: 'The price is $12.', finalTextStart: 0, blocks });
    expect(html).toContain('data-live="false"');
    expect(html).not.toContain('Using browser');
    expect(html).toContain('Used browser · Capture the page');
    expect(html).not.toContain('browser-widget-stop');
    expect(html).toContain('data-elanous-browser-capture');
    expect(summaryText(html)).toBe('What was done');
    expect(html).toContain('Worked for 57s');
    expect(workedForMs(blocks)).toBe(57_000);
  });

  it('a sign-in wall highlights «Open browser to continue» (the browser still does not open by itself)', () => {
    const facts = browserFactsFromOutput({ url: 'https://login.example/', title: 'Sign in', handoff: { mode: 'handed-off', reason: 'login', prompt: 'Sign in, then press Done' } }, 100);
    expect(facts).toEqual({ url: 'https://login.example/', title: 'Sign in', handoff: 'Sign in, then press Done' });
    const html = render({ ...base, text: '', streaming: true, blocks: [tool('o', 'desktop_browser_open', 'done', 0, 1, { url: 'https://login.example/' }, facts as Record<string, string>)] });
    expect(html).toContain('data-handoff=""');
    expect(html).toContain('Open browser to continue');
  });

  it('reads both chat paths: the runtime body and the ACP structured envelope; a capture over the cap keeps only the facts', () => {
    expect(browserFactsFromOutput({ output: 'x', structured: { url: 'https://a.example/', dataB64: 'QUJD' } }, 10)).toEqual({ url: 'https://a.example/', capture: 'data:image/png;base64,QUJD' });
    expect(browserFactsFromOutput({ url: 'https://a.example/', dataB64: 'QUJDQUJDQUJD' }, 4)).toEqual({ url: 'https://a.example/' });
    expect(browserFactsFromOutput('text', 10)).toBeNull();
    expect(browserStepWords('desktop_browser_open', { url: 'https://news.example/a' })).toBe('Open news.example');
    expect(browserStepWords('Tool: desktop_browser_snapshot', {})).toBe('Read the page');
    expect([durationWords(57_000), durationWords(125_000), durationWords(3_780_000)]).toEqual(['57s', '2m 5s', '1h 3m']);
  });

  it('Stop on the widget asks the chat to stop the running turn', () => {
    const seen: string[] = [];
    requestChatStop({ dispatchEvent: (e: Event) => { seen.push(e.type); return true; } });
    expect(seen).toEqual([CHAT_STOP_EVENT]);
  });

  it('a page outside a box drops the name of the box before it', () => {
    const inBox = tool('o', 'desktop_browser_open', 'done', 0, 1, { url: 'https://a.example/' }, { url: 'https://a.example/', box: 'work' });
    expect(browserWidget([inBox], false, 2)!.box).toBe('work');
    expect(browserWidget([inBox, tool('p', 'desktop_browser_open', 'done', 2, 3, { url: 'https://b.example/' }, { url: 'https://b.example/' })], false, 4)!.box).toBeNull();
  });

  it('a new page drops the old page\'s title and capture (never one card mixing two pages)', () => {
    const w = browserWidget([
      tool('a', 'desktop_browser_open', 'done', 0, 1, { url: 'https://a.example/' }, { url: 'https://a.example/', title: 'A', capture: 'data:image/png;base64,AAAA' }),
      tool('b', 'desktop_browser_open', 'running', 2, undefined, { url: 'https://b.example/' }),
    ], true, 3)!;
    expect({ url: w.url, title: w.title, capture: w.capture, sources: w.sources }).toEqual({ url: 'https://b.example/', title: null, capture: null, sources: ['https://a.example/'] });
  });

  it('the person\'s turn lasts until a result says it is over (a silent step keeps «Open browser to continue»)', () => {
    const wall = browserFactsFromOutput({ url: 'https://login.example/', handoff: { mode: 'handed-off', prompt: 'Sign in' } }, 10)!;
    const back = browserFactsFromOutput({ url: 'https://login.example/', handoff: { mode: 'returned' } }, 10)!;
    expect(back).toEqual({ url: 'https://login.example/', handedBack: true });
    const silent = tool('s', 'desktop_browser_state', 'running', 2, undefined, {});
    const open = tool('o', 'desktop_browser_open', 'done', 0, 1, { url: 'https://login.example/' }, wall as Record<string, string>);
    expect(browserWidget([open, silent], true, 3)!.handoff).toBe('Sign in');
    expect(browserWidget([open, silent, tool('t', 'desktop_browser_takeover', 'done', 3, 4, {}, back as unknown as Record<string, string>)], false, 5)!.handoff).toBeNull();
  });

  it('the side browser state is read from the window flag the desktop keeps (a card made later still knows)', () => {
    expect(sideBrowserOpen({})).toBe(false);
    expect(sideBrowserOpen({ [BROWSER_SIDE_FLAG]: true })).toBe(true);
    expect(sideBrowserOpen(null)).toBe(false);
  });

  it('only pages a finished step reached are sources (a running or failed open is an attempt)', () => {
    const w = browserWidget([
      tool('a', 'desktop_browser_open', 'done', 0, 1, { url: 'https://a.example/' }, { url: 'https://a.example/' }),
      tool('b', 'desktop_browser_open', 'error', 2, 3, { url: 'https://down.example/' }),
      tool('c', 'desktop_browser_open', 'running', 4, undefined, { url: 'https://c.example/' }),
    ], true, 5)!;
    expect(w.sources).toEqual(['https://a.example/']);
  });

  it('while the turn waits on the person (no browser step running) Stop stays and the line says the last step', () => {
    const blocks = [tool('o', 'desktop_browser_open', 'done', 0, 1_000, { url: 'https://login.example/' }, { url: 'https://login.example/', handoff: 'Sign in, then press Done' })];
    const html = render({ ...base, text: '', streaming: true, blocks });
    expect(html).toContain('data-live="false"');
    expect(html).toContain('Used browser · Open login.example');
    expect(html).toContain('data-elanous-action="browser-widget-stop"');
    expect(html).toContain('Open browser to continue');
  });
});

describe('BROWSER-CHAT-LIVE-MINIVIEW privacy', () => {
  it('does not show a previous capture during a private handoff', () => {
    const blocks = [
      tool('s', 'desktop_browser_screenshot', 'done', 0, 1, {}, { capture: 'data:image/png;base64,AAAA' }),
      tool('o', 'desktop_browser_open', 'done', 1, 2, {}, { handoff: 'Sign in to continue' }),
    ];
    const data = browserWidget(blocks, true, 2)!;
    const html = renderToStaticMarkup(<BrowserWidget data={data} streaming />);
    expect(html).toContain('Private step');
    expect(html).not.toContain('data:image/png;base64,AAAA');
  });
});
