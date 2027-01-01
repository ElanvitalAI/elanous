// SimKit adapter: the shipped page «Quick things» and the shipped row in the «+» of the chat, drawn on a played phone over a real door of a computer.
import { createElement, type ComponentType } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { ChatInput } from '../chat/ChatInput';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DaemonClient } from '@/lib/daemon-client';
import { PhoneLook } from '@/lib/phone-look';
import Page from '@/app/quick/page';
import { SHARE_EVENT } from '@/lib/share-into';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
interface PlayedPhone {
  /** Everything on the screen, as one line. */ words(): string;
  /** The rows of the list, first one first. */ rows(): string[];
  has(el: string): boolean; type(words: string): Promise<void>; row(name: string): Promise<void>; button(name: string, inside?: string): Promise<void>; buttons(inside: string): string[];
  fill(at: number, words: string, inside: string): Promise<void>; send(inside: string): Promise<void>; until(what: string, yes: () => boolean): Promise<void>;
  dragChosen(from: string, to: string): Promise<void>;
  /** The app was behind another one and comes back. */ front(): Promise<void>;
  clipboardText: string; denyRead: boolean; readonly reads: number; readonly copied: string[]; readonly opened: string[]; readonly went: string[]; /** The page may not copy: iOS outside a press. */ deny: boolean;
}

export type { PlayedPhone };
type PhoneEvidence = PlayedPhone & { fieldValues(inside: string): string[]; readonly shared: unknown[] };
export async function withPhonePage<T>(o: { baseUrl: string; headers: Record<string, string>; search?: string }, use: (phone: PhoneEvidence) => Promise<T>): Promise<T> {
  const before = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const kept = new Map<string, string>(), copied: string[] = [], opened: string[] = [], went: string[] = [], shared: unknown[] = [];
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  const phone = { deny: false, denyRead: false, clipboardText: '', reads: 0 };
  const play = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const seen = new EventTarget();
  play('document', { hidden: false, addEventListener: seen.addEventListener.bind(seen), removeEventListener: seen.removeEventListener.bind(seen), activeElement: null, cookie: '', documentElement: { hasAttribute: () => false }, querySelector: () => null });
  play('window', { localStorage: storage, sessionStorage: storage, location: { search: o.search ?? '' }, addEventListener() {}, removeEventListener() {}, dispatchEvent: (event: CustomEvent) => { if (event.type === SHARE_EVENT) { shared.push(event.detail); return false; } return true; }, open: (url: string) => { opened.push(url); return null; } });
  play('navigator', { language: 'ko-KR', userAgent: IPHONE, maxTouchPoints: 5, clipboard: { writeText: async (text: string) => { if (phone.deny) throw new Error('NotAllowedError'); copied.push(text); }, readText: async () => { phone.reads += 1; if (phone.denyRead) throw new Error('NotAllowedError'); return phone.clipboardText || '폰에 있던 것'; } } });
  play('IS_REACT_ACT_ENVIRONMENT', true);
  let tree: ReactTestRenderer | undefined;
  try {
    const client = new DaemonClient({ baseUrl: o.baseUrl, token: (o.headers.authorization ?? '').replace(/^Bearer /u, ''), provider: '' }), plain = client.fetchResponse.bind(client);
    client.fetchResponse = (path, init) => plain(path, { ...init, headers: { ...o.headers, ...(init?.headers as Record<string, string> | undefined) } }); // what the private network and the phone add
    const daemon = { client, config: { baseUrl: o.baseUrl, token: '', provider: '' }, sessionId: null, setSessionId() {}, setConfig() {} };
    const router = { push: (href: string) => { went.push(href); }, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
    const on = (child: unknown) => createElement(AppRouterContext.Provider, { value: router as never }, createElement(DaemonContext.Provider, { value: daemon as never }, createElement(PhoneLook, { value: true }, child as never)));
    // The way in: the row in the «+» of the chat.
    await act(async () => { tree = create(on(createElement(ChatInput, { onSubmit() {} }))); });
    const menu = () => tree!.root.findAll((one) => typeof one.type === 'string' && one.props['data-elanous-composer-more'] !== undefined)[0];
    if (menu()?.props.hidden !== true) throw new Error('the menu of the «+» is not closed at first');
    await act(async () => { tree!.root.findAll((one) => one.type === 'button' && one.props['aria-expanded'] === false && one.props['aria-label'] === '더 보기')[0]!.props.onClick(); });
    if (menu()?.props.hidden !== false) throw new Error('the «+» did not open its menu');
    const way = menu()!.findAll((one) => one.type === 'a' && one.props['data-elanous-quick'] !== undefined)[0];
    if (way?.props.href !== '/quick') throw new Error(`the row in the chat leads to ${String(way?.props.href)}`);
    await act(async () => { tree!.unmount(); tree = create(on(createElement(Page as ComponentType))); });
    const said = (one: ReactTestInstance | string): string => (typeof one === 'string' ? one : one.children.map(said).join(' ')).replace(/\s+/gu, ' ').trim();
    const el = (name: string) => tree!.root.findAll((one) => typeof one.type === 'string' && one.props['data-el'] === name);
    const nameOf = (one: ReactTestInstance) => (one.props['aria-label'] as string | undefined) ?? said(one);
    const rowsHere = () => tree!.root.findAll((one) => one.type === 'li' && typeof one.props['data-thing'] === 'string');
    const within = (inside?: string) => { if (!inside) return tree!.root; const found = el(inside)[0]; if (!found) throw new Error(`not on the screen: ${inside} (${said(tree!.root)})`); return found; };
    const hit = async (one: ReactTestInstance | undefined, what: string) => { if (!one) throw new Error(`no such button: ${what} (${said(tree!.root)})`); if (one.props.disabled) throw new Error(`cannot be pressed: ${what}`); await act(async () => { one.props.onClick({}); }); };
    return await use(Object.assign(phone, {
      copied, opened, went, shared, words: () => said(tree!.root), rows: () => rowsHere().map(said), has: (name: string) => el(name).length > 0,
      fieldValues: (inside: string) => within(inside).findAll((one) => one.type === 'input' || one.type === 'textarea').map((one) => String(one.props.value ?? '')),
      dragChosen: async (from: string, to: string) => {
        const row = (name: string) => within('quick.chosen').findAll((one) => one.type === 'li' && said(one).includes(name))[0];
        const source = row(from), target = row(to);
        if (!source || !target) throw new Error(`drag rows: expected ${from} and ${to}, saw ${said(within('quick.chosen'))}`);
        await act(async () => { source.props.onDragStart({}); });
        await act(async () => { target.props.onDrop({ preventDefault() {} }); });
      },
      front: async () => { await act(async () => { seen.dispatchEvent(new Event('visibilitychange')); }); },
      type: async (value: string) => { await act(async () => { within('quick.page').findAll((one) => one.type === 'input' && one.props.type === 'search')[0]!.props.onChange({ target: { value }, currentTarget: { value }, nativeEvent: {} }); }); },
      row: async (name: string) => { const row = rowsHere().find((one) => said(one).includes(name)); await hit(row?.findAllByType('button')[0], name); },
      buttons: (inside: string) => within(inside).findAllByType('button').map(nameOf),
      button: async (name: string, inside?: string) => hit(within(inside).findAllByType('button').find((one) => nameOf(one) === name), name),
      fill: async (at: number, value: string, inside: string) => { await act(async () => { within(inside).findAll((one) => one.type === 'input' || one.type === 'textarea')[at]!.props.onChange({ target: { value }, currentTarget: { value }, nativeEvent: {} }); }); },
      send: async (inside: string) => { await act(async () => { within(inside).props.onSubmit({ preventDefault() {} }); }); },
      until: async (what: string, yes: () => boolean) => { for (const last = Date.now() + 20_000; !yes();) { if (Date.now() > last) throw new Error(`not in time: ${what} (${said(tree!.root)})`); await act(async () => { await new Promise((done) => setTimeout(done, 20)); }); } }, // wait-reason: the real door answers over a real socket
    }) as PhoneEvidence);
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    for (const [key, was] of before) { if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key); }
  }
}
