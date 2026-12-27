import { afterEach, describe, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { WorkPageCard } from './WorkPageCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: ReactTestRenderer | undefined;
const origWindow = globalThis.window;
const origDocument = globalThis.document;

afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  (globalThis as any).window = origWindow;
  (globalThis as any).document = origDocument;
});

function setupWorkCard(opts?: { entries?: any[] }) {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const listeners: Record<string, Array<(e: any) => void>> = {};
  const cardWindowReplies: any[] = [];
  const otherWindowReplies: any[] = [];
  const cardWindow = { postMessage: (msg: any) => cardWindowReplies.push(msg) } as unknown as Window;
  const otherWindow = { postMessage: (msg: any) => otherWindowReplies.push(msg) } as unknown as Window;

  (globalThis as any).window = {
    addEventListener: (t: string, fn: (e: any) => void) => { (listeners[t] ??= []).push(fn); },
    removeEventListener: (t: string, fn: (e: any) => void) => {
      listeners[t] = (listeners[t] ?? []).filter((x) => x !== fn);
    },
  };
  (globalThis as any).document = {
    querySelectorAll: () => [],
  };

  const work = {
    id: 'w-abc123def456',
    title: 'Haion Hair',
    parts: [
      {
        kind: 'booking',
        id: 'p-book',
        title: 'Booking',
        timezone: 'Asia/Seoul',
        fields: [
          { id: 'name', label: 'Name', type: 'text', required: true, max: 40 }, // 출처: #56621 · sample values
          { id: 'phone', label: 'Phone', type: 'phone', required: true, max: 20 }, // 출처: #56621 · sample values
        ],
        maxOpenPerVisitor: 3, // 출처: #56621 · sample values
        slotMinutes: 30,
        resources: ['r1'],
        hours: { sun: [['10:00', '18:00']], mon: [['10:00', '18:00']], tue: [['10:00', '18:00']], wed: [['10:00', '18:00']], thu: [['10:00', '18:00']], fri: [['10:00', '18:00']], sat: [['10:00', '18:00']] },
        closedDates: [],
        daysAhead: 14,
        minMinutesAhead: 0, // 출처: #56621 · sample values
        maxSlots: 4, // 출처: #56621 · sample values
        services: [{ id: 'cut', name: 'Cut', minutes: 30 }], // 출처: #56621 · sample values
      },
    ],
  };

  const entries = opts?.entries ?? [];
  const fetchResponse = async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    if (path === '/v1/works/w-abc123def456') return new Response(JSON.stringify(work), { status: 200 });
    if (path === '/v1/works/w-abc123def456/page') return new Response('<!doctype html><html><body><section data-part="p-book"></section></body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    if (path === '/v1/works/w-abc123def456/entries') return new Response(JSON.stringify({ entries }), { status: 200 });
    if (path === '/v1/works/w-abc123def456/parts/p-book/send') return new Response(JSON.stringify({ answer: 'done' }), { status: 200 });
    if (path === '/v1/works/w-abc123def456/parts/p-book/taken') return new Response(JSON.stringify({ slots: [] }), { status: 200 });
    return new Response('{}', { status: 200 });
  };
  const client = {
    fetchResponse,
    fetchJson: async <T,>(path: string, init?: RequestInit) => (await fetchResponse(path, init)).json() as Promise<T>,
  } as unknown as DaemonClient;

  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'chat', setSessionId: () => {}, setConfig: () => {} };

  const dispatch = async (ev: { source: any; data: any }) => {
    for (const fn of listeners['message'] ?? []) fn(ev);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  };

  return { daemon, calls, cardWindow, otherWindow, cardWindowReplies, otherWindowReplies, dispatch };
}

describe('WorkPageCard', () => {
  test('ignores messages from another window, another type, or another part; accepts valid frame message', async () => {
    const s = setupWorkCard();
    await act(async () => {
      tree = create(
        <DaemonContext.Provider value={s.daemon}>
          <WorkPageCard id="w-abc123def456" />
        </DaemonContext.Provider>,
        {
          createNodeMock: (el) => {
            if (el.type === 'div' && el.props['data-elanous-work-card']) {
              return {
                querySelector: (sel: string) => sel === '[data-elanous-chat-page]' ? { getAttribute: () => 'card' } : null,
                querySelectorAll: (sel: string) => sel === 'iframe' ? [{ contentWindow: s.cardWindow }] : [],
              };
            }
            return {};
          },
        },
      );
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const beforeCalls = s.calls.length;

    // 1. Another window
    await s.dispatch({ source: s.otherWindow, data: { type: 'elanous-part', n: 1, call: 'send', part: 'p-book', id: 'e-12345678', content: { service: 'cut', fields: { name: 'A', phone: '0212345678' } }, slots: [] } });
    expect(s.calls.length).toBe(beforeCalls);
    expect(s.otherWindowReplies).toHaveLength(0);
    expect(s.cardWindowReplies).toHaveLength(0);

    // 2. Another type
    await s.dispatch({ source: s.cardWindow, data: { type: 'other-msg', n: 2, call: 'send', part: 'p-book' } });
    expect(s.calls.length).toBe(beforeCalls);
    expect(s.cardWindowReplies).toHaveLength(0);

    // 3. Another part
    await s.dispatch({ source: s.cardWindow, data: { type: 'elanous-part', n: 3, call: 'send', part: 'p-unknown' } });
    expect(s.calls.length).toBe(beforeCalls);
    expect(s.cardWindowReplies).toHaveLength(0);

    // 4. Valid message from card frame
    await s.dispatch({ source: s.cardWindow, data: { type: 'elanous-part', n: 4, call: 'send', part: 'p-book', id: 'e-12345678', content: { service: 'cut', fields: { name: 'A', phone: '0212345678' } }, slots: ['2027-01-03T10:00+09:00/r1'] } });
    expect(s.calls.some((c) => c.path === '/v1/works/w-abc123def456/parts/p-book/send')).toBe(true);
    expect(s.cardWindowReplies).toEqual([{ type: 'elanous-part-answer', n: 4, answer: 'done' }]);
    expect(s.otherWindowReplies).toHaveLength(0);
    // Refreshes entries after send
    expect(s.calls.filter((c) => c.path === '/v1/works/w-abc123def456/entries').length).toBeGreaterThanOrEqual(2); // 출처: #56621 · sample values
  });

  test('a card of the same name beside the chat is not this card; its own place beside the chat is', async () => {
    const s = setupWorkCard();
    const place = (page: string, win: Window) => ({ getAttribute: (n: string) => n === 'data-elanous-chat-page-id' ? page : 'Haion Hair.html', querySelectorAll: () => [{ contentWindow: win }] });
    (globalThis as any).document = { querySelectorAll: () => [place(':r1:', s.cardWindow), place(':r2:', s.otherWindow)] };
    await act(async () => {
      tree = create(
        <DaemonContext.Provider value={s.daemon}>
          <WorkPageCard id="w-abc123def456" />
        </DaemonContext.Provider>,
        { createNodeMock: (el) => el.type === 'div' && (el.props as Record<string, unknown>)['data-elanous-work-card'] ? { querySelector: () => ({ getAttribute: () => ':r1:' }), querySelectorAll: () => [] } : {} },
      );
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const ask = { type: 'elanous-part', n: 1, call: 'taken', part: 'p-book' };
    await s.dispatch({ source: s.otherWindow, data: ask });
    expect(s.otherWindowReplies).toHaveLength(0);
    await s.dispatch({ source: s.cardWindow, data: ask });
    expect(s.cardWindowReplies).toEqual([{ type: 'elanous-part-answer', n: 1, answer: [] }]);
  });

  test('renders entries with tel: link, clash, try badge, and step back line', async () => {
    const s = setupWorkCard({
      entries: [{
        id: 'e-1',
        part: 'p-book',
        slots: ['2027-01-03T10:00+09:00/r1'],
        content: { service: 'cut', fields: { name: 'Kim', phone: '0212345678' } },
        receivedAt: '2027-01-01T00:00:00.000Z',
        state: 'new',
        from: 'try',
        clash: true,
      }],
    });
    await act(async () => {
      tree = create(
        <DaemonContext.Provider value={s.daemon}>
          <WorkPageCard id="w-abc123def456" />
        </DaemonContext.Provider>,
      );
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const json = JSON.stringify(tree!.toJSON());
    expect(json).toContain('tel:0212345678');
    expect(json).toContain('Two bookings at the same time');
    expect(json).toContain('Entered in the app');
    expect(json).toContain('Bookings are kept.');
    expect(json).toContain('Incoming bookings 1');
  });
});
