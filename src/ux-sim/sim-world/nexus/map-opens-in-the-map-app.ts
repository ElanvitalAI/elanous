// Drive the shipped chat entry; storage, browser navigation, and the answer are played.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
const { ChatMessageView } = pwa(fileURLToPath(new URL('../../../../apps/pwa/src/components/chat/ChatMessage.tsx', import.meta.url)));
interface Node { type: unknown; props: Record<string, any>; children: Array<Node | string>; findAll(test: (n: Node) => boolean): Node[] }
const text = (n: Node): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-OPENS-IN-THE-MAP-APP', title: 'A press hands a place to the chosen map',
  async run(ctx) {
    const keys = ['navigator', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
    const store = new Map<string, string>();
    let tree: any;
    try {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'ko-KR', userAgent: 'Android' } });
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
      const render = async (id: string, body: string) => {
        const message = { id, role: 'assistant', text: `\`\`\`map\n${body}\n\`\`\``, timestamp: 1 };
        await act(async () => { const el = createElement(ChatMessageView, { key: id, message }); if (tree) tree.update(el); else tree = create(el); });
      };
      const find = (test: (n: Node) => boolean): Node[] => tree.root.findAll((n: Node) => typeof n.type === 'string' && test(n));
      const actions = () => find(n => 'data-elanous-map-actions' in n.props)[0];
      const links = () => actions().findAll(n => n.type === 'a');
      const press = async (n: Node) => { const href = String(n.props.href); const click = n.props.onClick; await act(async () => click?.({})); return href; };
      const menu = async () => { const b = actions().findAll(n => n.type === 'button')[0]; await press(b); };
      const block = 'places:\n  - name: "Cafe, A/B"\n    address: "123 Main Street"\n    source: guide\n    lat: 37.5\n    lng: 127';
      await render('one', block);
      assert.ok(actions(), 'U1 expected a handoff on the played chat card; saw none');
      let href = await press(links()[0]);
      assert.equal(href, 'https://map.kakao.com/link/map/Cafe%2C%20A%2FB,37.5,127', `C1 expected Kakao name and point; saw ${href}`);
      await menu();
      const naver = links().find(n => text(n).includes('네이버'));
      assert.ok(naver, 'C1 expected Naver option; saw no Naver option');
      href = await press(naver!);
      const url = new URL(href);
      assert.equal(url.searchParams.get('name'), 'Cafe, A/B', `C1 expected whole Naver name; saw ${url.searchParams.get('name')}`);
      assert.equal(url.searchParams.get('lat'), '37.5', `C1 expected Naver latitude; saw ${url.searchParams.get('lat')}`);
      assert.equal(url.searchParams.get('lng'), '127', `C1 expected Naver longitude; saw ${url.searchParams.get('lng')}`);
      const fallback = /S\.browser_fallback_url=([^;]+)/.exec(href)?.[1];
      assert.ok(fallback, `E2 expected Android browser fallback; saw ${href}`);
      assert.equal(new URL(decodeURIComponent(fallback!)).hostname, 'map.naver.com', `E2 expected Naver web fallback; saw ${fallback}`);
      await render('two', block);
      assert.ok(text(links()[0]).includes('네이버'), `C1 expected last choice Naver; saw ${text(links()[0])}`);
      await menu();
      const apple = links().find(n => text(n).includes('애플'));
      assert.ok(apple, 'C1 expected Apple option; saw none');
      href = await press(apple!);
      assert.equal(new URL(href).searchParams.get('q'), 'Cafe, A/B', `C1 expected whole Apple name; saw ${href}`);
      assert.equal(new URL(href).searchParams.get('ll'), '37.5,127', `C1 expected Apple point; saw ${href}`);
      await render('three', 'places:\n  - name: "Cafe, A/B"\n    address: "123 Main Street"');
      href = await press(links()[0]);
      assert.equal(new URL(href).searchParams.get('q'), '123 Main Street', `E1 expected address search; saw ${href}`);
      ctx.recorder.step('Played card hands the named point to each chosen provider; an address search and Android fallback are provided');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'MAP-OPENS-IN-THE-MAP-APP'); }
    finally {
      if (tree) await act(async () => tree.unmount());
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
