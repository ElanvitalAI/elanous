// Drive the shipped palette with fake browser, clock zone, daemon and clipboard.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { DesktopCommandPalette } from '../../../../apps/pwa/src/components/shell/DesktopCommandPalette';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { simWorldFailure, type SimWorldScenario } from '../types';
import { calcSource } from '../../../one-box/calc';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement, act } = requirePwa('react');
const { create } = requirePwa('react-test-renderer');
const { AppRouterContext } = requirePwa('next/dist/shared/lib/app-router-context.shared-runtime');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CALCULATE-IN-THE-BOX', title: 'A palette answers calculations locally',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://device.test/app/chat/' });
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Event', 'CustomEvent', 'IS_REACT_ACT_ENVIRONMENT', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'] as const;
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    const oldTz = process.env.TZ;
    let tree: any;
    const copies: string[] = [];
    let requests = 0;
    let nativeRequests = 0;
    try {
      process.env.TZ = 'Asia/Seoul';
      Object.defineProperty(dom.window.navigator, 'userAgent', { configurable: true, value: 'Electron/39' });
      dom.window.open = ((url: string) => {
        nativeRequests++;
        const id = Number(new URL(url).searchParams.get('id'));
        queueMicrotask(() => dom.window.dispatchEvent(new dom.window.CustomEvent('elanous:one-box', { detail: { id, sources: { history: [], bookmarks: [], tabs: [], commands: [], recipes: [] } } })));
        return null;
      }) as never;
      for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : dom.window[key as keyof Window] });
      Object.defineProperty(dom.window.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copies.push(text); } } });
      dom.window.localStorage.setItem('elanous.desktop.view.v1', 'full');
      const client = { fetchJson: async (path: string) => { requests++; return path === '/v1/projects' ? { projects: [] } : { needsYou: { ok: true, items: [] } }; } };
      const provider = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'synthetic', setConfig() {}, setSessionId() {} };
      const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
      await act(async () => { tree = create(createElement(AppRouterContext.Provider, { value: router }, createElement(DaemonContext.Provider, { value: provider }, createElement(DesktopCommandPalette)))); });
      await act(async () => tree.root.findByProps({ 'data-el': 'desktop.command-k.chip' }).props.onClick());
      const before = requests;
      const nativeBefore = nativeRequests;
      const networkCalls: string[] = [];
      for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'] as const) {
        const blocked = function () { networkCalls.push(name); throw new Error(`unexpected ${name} during typing`); };
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: blocked });
        Object.defineProperty(dom.window, name, { configurable: true, writable: true, value: blocked });
      }
      const input = () => tree.root.findByType('input');
      const answers: [string, string][] = [
        ['1290000*0.033','42570'], ['2+3*4','14'], ['(2+3)*4','20'], ['20/4','5'], ['3-5','-2'], ['0*2','0'], ['0.1+0.2','0.3'], ['12÷3','4'], ['12×3','36'], ['-2+3','1'],
        ['2^3','8'], ['2^3^2','512'], ['50%','0.5'], ['200*5%','10'], ['3만+2억','200030000'], ['1억','100000000'], ['2만','20000'], ['7+8','15'], ['9/3','3'], ['(8-3)*2','10'],
        ['35평 m²','115.702479338843 m²'], ['3근 kg','1.8 kg'], ['2되 L','3.6078 L'], ['5 km m','5000 m'], ['100 cm m','1 m'], ['1000 g kg','1 kg'], ['1 L mL','1000 mL'], ['1 m km','0.001 km'], ['도쿄 9시','09:00'], ['seoul 21:30','21:30'],
      ];
      const firstTitle = () => tree.root.findAllByType('li')[0]?.findByType('button').findAllByType('span').at(-1)?.children.join('');
      for (const [query, expected] of answers) {
        await act(async () => input().props.onChange({ target: { value: query } }));
        assert.deepEqual({ answer: firstTitle(), network: networkCalls, daemon: requests, bridge: nativeRequests }, { answer: expected, network: [], daemon: before, bridge: nativeBefore }, `first row for ${query} without AI or network`);
      }
      const RealDate = globalThis.Date;
      try {
        class FakeDate extends RealDate {
          constructor(value?: string | number | Date) { super(value === undefined ? '2026-01-15T12:00:00Z' : value as string); }
          static now() { return RealDate.parse('2026-01-15T12:00:00Z'); }
        }
        globalThis.Date = FakeDate as DateConstructor;
        await act(async () => input().props.onChange({ target: { value: '시드니 9시' } }));
        assert.equal(firstTitle(), '07:00', 'Sydney 09:00 in Seoul during January');
        await act(async () => input().props.onChange({ target: { value: '뉴욕 23시' } }));
        assert.equal(firstTitle(), '13:00 (+1 day)', 'New York 23:00 is the following day in Seoul');
      } finally { globalThis.Date = RealDate; }
      await act(async () => input().props.onChange({ target: { value: '1/0' } }));
      assert.deepEqual(calcSource.rows('1/0', 10), [], 'division by zero produces no calculator row');
      assert.deepEqual(tree.root.findAllByType('li').map((row: any) => row.findByType('button').findAllByType('span').at(-1)?.children.join('')), ['Ask AI: 1/0'], 'palette keeps only the Ask AI fallback for division by zero');
      for (const query of ['010-' + '1234-5678', '2026-12-30', '0.4.33']) {
        await act(async () => input().props.onChange({ target: { value: query } }));
        assert.deepEqual(tree.root.findAllByType('li').map((row: any) => row.findByType('button').findAllByType('span').at(-1)?.children.join('')), [`Ask AI: ${query}`], `no calculation in any row for ${query}`);
      }
      for (const query of ['010-' + '1234-5678','2026-12-30','0.4.33','1/0','0/0','',' ','12','1.2.3','1+','1*','1..2+3','(1+2','1+2)','https://x','USD 10','10원','a+1','2026-12-31','2**3']) {
        await act(async () => input().props.onChange({ target: { value: query } }));
        const first = firstTitle();
        assert.ok(query.trim() ? !first || first.startsWith('Ask AI:') : first === 'Overview', `no calculation for ${query}, saw ${first}`);
      }
      await act(async () => input().props.onChange({ target: { value: '1290000*0.033' } }));
      assert.equal(requests, before, 'typing must not call daemon');
      await act(async () => tree.root.findAllByType('li')[0].findByType('button').props.onClick());
      assert.deepEqual(copies, ['42570'], 'selecting first row copies its answer');
      const { createRoot } = requirePwa('react-dom/client');
      const container = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(container);
      const root = createRoot(container);
      try {
        await act(async () => root.render(createElement(AppRouterContext.Provider, { value: router }, createElement(DaemonContext.Provider, { value: provider }, createElement(DesktopCommandPalette)))));
        await act(async () => (container.querySelector('[data-el="desktop.command-k.chip"]') as HTMLButtonElement).click());
        const field = container.querySelector('input')!;
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
        for (const [query, expected] of [['2+3','5'], ['3근 kg','1.8 kg'], ['도쿄 9시','09:00'], ['010-' + '1234-5678','Ask AI: 010-' + '1234-5678']]) {
          await act(async () => {
            setter.call(field, '');
            field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
            for (const char of query) {
              setter.call(field, field.value + char);
              field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
            }
          });
          assert.deepEqual({ input: field.value, answer: container.querySelector('li button span span')?.textContent }, { input: query, answer: expected }, `typing ${query} displays the input and expected first row`);
        }
      } finally { await act(async () => root.unmount()); container.remove(); }
      assert.equal(requests, before + 2, 'only opening the second palette loads daemon snapshots');
      assert.deepEqual(networkCalls, [], 'typing calculations makes no fetch, XHR, WebSocket or EventSource requests, including AI requests');
      ctx.recorder.event('calculate.palette', { answerCount: answers.length, refusedCount: 20, copied: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), String(error)); }
    finally {
      if (tree) await act(async () => tree.unmount());
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
      if (oldTz === undefined) delete process.env.TZ; else process.env.TZ = oldTz;
      dom.window.close();
    }
  },
}];
