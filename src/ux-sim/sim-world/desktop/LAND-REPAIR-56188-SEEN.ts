import { createRequire } from 'node:module';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { ChatLayout } from '../../../../apps/pwa/src/components/chat/ChatLayout';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');

async function probe(language: string): Promise<{ empty: string; atOnce: string; reported: string; unavailable: string }> {
  const g = globalThis as Record<string, unknown>;
  const keys = ['window', 'document', 'navigator', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'];
  const prev = new Map(keys.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)]));
  const put = (k: string, v: unknown) => Object.defineProperty(g, k, { configurable: true, writable: true, value: v });
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
  const listeners = new Set<(frame: unknown) => void>();
  const acp = { on: (n: string, h: (f: unknown) => void) => { if (n === 'sessionUpdate') listeners.add(h); return () => listeners.delete(h); }, onAny: () => () => {}, onRequest: () => () => {}, close: () => {}, send: async () => ({}), ready: Promise.resolve('s1') };
  const client = { connectAcp: () => acp, voiceWsUrl: () => '', voiceCost: async () => ({}), subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {}, fetchJson: async () => ({ messages: [] }), fetchResponse: async () => Response.json({ items: [], decisions: [], seats: [], messages: [] }) };
  let view: ReturnType<typeof create> | undefined;
  try {
    put('IS_REACT_ACT_ENVIRONMENT', true);
    put('navigator', { language });
    put('window', Object.assign(new EventTarget(), { sessionStorage: storage, localStorage: storage, innerWidth: 1200, location: { search: '', href: 'http://localhost/app/chat' }, history: { state: null, replaceState() {} } }));
    put('document', new EventTarget());
    put('localStorage', storage);
    await act(async () => { view = create(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '/', token: '', provider: '' }, sessionId: 's1', setSessionId() {}, setConfig() {} } as never }, createElement(ChatLayout))); });
    const read = () => JSON.stringify(view!.toJSON());
    const press = async () => { await act(async () => { view!.root.findAll((node: any) => node.type === 'span' && node.props['data-chat-context-room'] !== undefined)[0]!.findByType('button').props.onClick(); }); return read(); };
    const empty = read();
    const send = async (update: unknown) => { await act(async () => { for (const h of listeners) h({ params: { sessionId: 's1', update } }); }); return read(); };
    const atOnce = await send({ sessionUpdate: 'usage_update', used: 4200, size: 10000, breakdown: { system: 1200, tools: 800, messages: 2000, attachments: 200 } });
    const reported = await press();
    const unavailable = await send({ sessionUpdate: 'usage_update', used: 4200, size: 10000 });
    return { empty, atOnce, reported, unavailable };
  } finally {
    if (view) await act(async () => { view!.unmount(); });
    for (const k of keys) { const d = prev.get(k); if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-56188-SEEN',
  title: 'Chat shows nothing when it does not know, one short word when it does, and the numbers after a press',
  async run(ctx) {
    const ko = await probe('ko-KR');
    const en = await probe('en-US');
    const checks = [
      ['ko empty says nothing', !ko.empty.includes('data-chat-context')],
      ['ko one short word', ko.atOnce.includes('대화 공간 42%') && !ko.atOnce.includes('토큰')],
      ['en one short word', en.atOnce.includes('Chat space 42%') && !en.atOnce.includes('tokens')],
      ['en empty says nothing', !en.empty.includes('data-chat-context')],
      ['ko breakdown categories', ko.reported.includes('무엇이 차지하나: 시스템 1,200 · 도구 800 · 대화 2,000 · 첨부 200 토큰')],
      ['ko breakdown unavailable reason', ko.unavailable.includes('무엇이 차지하나: 알 수 없음 (모델이 항목별 내역을 보내지 않았습니다)')],
      ['ko capacity localized', ko.reported.includes('10,000 토큰 가운데 4,200 사용 · 남음: 5,800 토큰')],
      ['en breakdown categories', en.reported.includes('Context breakdown: system 1,200 · tools 800 · messages 2,000 · attachments 200 tokens')],
      ['en breakdown unavailable reason', en.unavailable.includes('Context breakdown: unavailable (not reported by the model)')],
    ] as const;
    for (const [label, ok] of checks) ctx.recorder.event('chat.context-repair-56188', { label, ok });
    const failed = checks.filter(([, ok]) => !ok).map(([label]) => label);
    return failed.length ? { ok: false, diff: `failed: ${failed.join(', ')}` } : { ok: true };
  },
}];
