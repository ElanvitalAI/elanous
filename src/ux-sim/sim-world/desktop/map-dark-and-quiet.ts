// MAP-DARK-AND-QUIET — drive the shipped chat entry with a fake page theme and fake map pictures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
const ChatMessageView = pwa(fileURLToPath(new URL('../../../../apps/pwa/src/components/chat/ChatMessage.tsx', import.meta.url))).ChatMessageView;
interface Node { type: unknown; props: Record<string, any>; children: Array<Node | string>; findAll(test: (node: Node) => boolean): Node[] }
const text = (node: Node): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-DARK-AND-QUIET',
  title: 'The map follows page light and dark themes with readable Korean names',
  async run(ctx) {
    const keys = ['navigator', 'document', 'getComputedStyle', 'MutationObserver', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    let dark = false;
    const watchers = new Set<() => void>();
    const document = { documentElement: { colorScheme: 'light' } };
    class FakeMutationObserver {
      constructor(private readonly callback: () => void) {}
      observe() { watchers.add(this.callback); }
      disconnect() { watchers.delete(this.callback); }
    }
    let tree: any;
    try {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'ko-KR', userAgent: '' } });
      Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
      Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: () => ({ colorScheme: dark ? 'dark' : 'light' }) });
      Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: FakeMutationObserver });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
      const block = [
        'places:',
        '  - name: Busan Market',
        '    koreanName: 부산 시장',
        '    source: guide',
        '    lat: 35.1796',
        '    lng: 129.0756',
        '  - name: Village without Korean form',
        '    source: guide',
        '    lat: 37.5665',
        '    lng: 126.978',
      ].join('\n');
      const mapText = ['```map', block, '```'].join('\n');
      const render = async () => {
        const element = createElement(ChatMessageView, { message: { id: 'map-dark-quiet', role: 'assistant', text: mapText, timestamp: 1 } });
        await act(async () => { if (tree) tree.update(element); else tree = create(element); });
        await act(async () => { await Promise.resolve(); });
      };
      const find = (test: (node: Node) => boolean): Node[] => tree.root.findAll((node: Node) => typeof node.type === 'string' && test(node));
      await render();
      const viewport = () => find(node => 'data-elanous-map-viewport' in node.props)[0]!;
      const rows = () => find(node => 'data-elanous-map-row' in node.props);
      assert.equal(rows().length, 2, 'C1 expected two map rows');
      assert.ok(text(rows()[0]!).includes('부산 시장'), 'C1 expected Korean name first');
      assert.ok(text(rows()[1]!).includes('Village without Korean form'), 'C1 expected original name fallback');
      const lightBackground = viewport().props.style.backgroundColor;
      assert.equal(viewport().props['data-elanous-map-ground'], 'asked', 'U1 expected map source request state');
      assert.ok(find(node => node.type === 'button' && String(node.props['aria-label']).includes('부산 시장')).length > 0, 'C1 expected Korean pin label');

      dark = true;
      document.documentElement.colorScheme = 'dark';
      await act(async () => { for (const notify of watchers) notify(); });
      const darkBackground = viewport().props.style.backgroundColor;
      assert.notEqual(darkBackground, lightBackground, 'E1 expected dark theme to repaint the open map');
      assert.equal(darkBackground, '#1D2751', 'C1 expected the DESIGN.md dark map ground');
      const tileLayer = find(node => 'data-elanous-map-tile' in node.props)[0]!;
      assert.ok(String(tileLayer.props.style.filter).includes('invert'), 'C1 expected dark map tile treatment');
      ctx.recorder.step('C1 light/dark map style and Korean-first names');
      ctx.recorder.step('E1 theme mutation repaints an open map');
      ctx.recorder.step('U1 changed page theme while card stood');
      ctx.recorder.event('chat.map.style', { modes: 2, koreanFirst: true, fallback: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'MAP-DARK-AND-QUIET');
    } finally {
      if (tree) await act(async () => tree.unmount());
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];
