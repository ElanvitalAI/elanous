// WEB-CHAT-PAGE-SENDS — the whole page of a member's web chat: its provider, its health watch and its chat. It may call four addresses only.
import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonProvider } from '@/components/providers/DaemonProvider';
import { ChatInput } from './ChatInput';
import { ChatLayout } from './ChatLayout';
import { ChatQueueChips } from './ChatQueueChips';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const pass = (ms: number) => act(() => new Promise<void>((done) => { setTimeout(done, ms); })); // wait-reason: the page's own requests

/** The page on the member's own address; `status`: what the computer (or the relay, when the computer is away) answers there. */
async function page(status: () => Response, run: (d: { say(text: string): Promise<void>; said: string[]; asked: string[]; waiting(): string[]; front(): Promise<void> }) => Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>, keys = ['window', 'document', 'navigator', 'fetch', 'localStorage', 'sessionStorage'], saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(g, key)] as const);
  const store = () => { const kept = new Map<string, string>(); return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } }; };
  const put = (key: string, value: unknown) => Object.defineProperty(g, key, { configurable: true, writable: true, value });
  const local = store(), session = store(), origin = 'https://owner.elanous.app';
  put('localStorage', local); put('sessionStorage', session);
  put('window', Object.assign(new EventTarget(), { localStorage: local, sessionStorage: session, innerWidth: 1200, location: { origin, href: `${origin}/app/chat/`, pathname: '/app/chat/', search: '', hash: '', protocol: 'https:', host: 'owner.elanous.app', hostname: 'owner.elanous.app' }, history: { state: null, replaceState() {} } }));
  put('document', Object.assign(new EventTarget(), { visibilityState: 'visible', hidden: false, querySelector: (selector: string) => selector.includes('elanous-bare-webchat') ? { getAttribute: () => '1' } : null }));
  put('navigator', { userAgent: 'fixture', language: 'ko-KR' });
  const said: string[] = [], asked: string[] = [];
  put('fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(String(input), origin).pathname;
    asked.push(path);
    if (path === '/app/chat/relay-status') return status();
    if (path !== '/v1/prompt/stream') return new Response('Not Found', { status: 404 });
    said.push((JSON.parse(String(init?.body)) as { userText: string }).userText);
    return new Response('event: turn-begin\ndata: {"sessionId":"made"}\n\nevent: turn-end\ndata: {"ok":true,"sessionId":"made","text":"reply","stopReason":"end_turn"}\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  let tree!: ReactTestRenderer;
  try {
    await act(async () => { tree = create(<DaemonProvider><ChatLayout /></DaemonProvider>); });
    await pass(30);
    await run({ said, asked, say: async (text) => { await act(async () => { void tree.root.findByType(ChatInput).props.onSubmit(text); }); await pass(30); },
      waiting: () => tree.root.findAllByType(ChatQueueChips).flatMap((chips) => (chips.props.queue as { text: string }[]).map((one) => one.text)),
      front: async () => { await act(async () => { (globalThis.document as unknown as EventTarget).dispatchEvent(new Event('visibilitychange')); }); await pass(30); } });
  } finally {
    await act(async () => { tree?.unmount(); });
    for (const [key, was] of saved) if (was) Object.defineProperty(g, key, was); else delete g[key];
  }
}

test('the computer is there: a message goes out at once, and the page never asks for the health', async () => {
  await page(() => Response.json({ state: 'ok' }), async ({ say, said, asked, waiting }) => {
    await say('안녕');
    expect([said, waiting(), asked.includes('/v1/health')]).toEqual([['안녕'], [], false]);
  });
});

test('the computer is away: the message waits in sight, and goes out once when the page comes back to the front', async () => {
  let there = false;
  await page(() => there ? Response.json({ state: 'ok' }) : new Response('Host unavailable', { status: 503 }), async ({ say, said, waiting, front }) => {
    await say('나중에');
    expect([said, waiting()]).toEqual([[], ['나중에']]);
    there = true; await front();
    expect([said, waiting()]).toEqual([['나중에'], []]);
  });
});

test('the sign-in has ended: the message goes out, so that the page can say so; a page in place of the answer is no yes', async () => {
  await page(() => Response.json({ error: 'webchat-session-invalid' }, { status: 401 }), async ({ say, said }) => { await say('안녕'); expect(said).toEqual(['안녕']); });
  await page(() => new Response('<html>', { headers: { 'content-type': 'text/html' } }), async ({ say, said }) => { await say('안녕'); expect(said).toEqual([]); });
});
