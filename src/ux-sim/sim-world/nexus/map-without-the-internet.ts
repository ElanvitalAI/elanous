// A saved answer enters the shipped session-restoration and chat rendering path; only picture responses are played.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
interface Node {
  type: unknown;
  props: Record<string, any>;
  children: Array<Node | string>;
  findAll(test: (node: Node) => boolean): Node[];
}
const textOf = (node: Node): string => node.children.map((child) => typeof child === 'string' ? child : textOf(child)).join('');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-WITHOUT-THE-INTERNET',
  title: 'Saved map content survives missing pictures and recovers',
  async run(ctx) {
    const saved = join(ctx.universeRoot, 'answer.json');
    const answer = '```map\n' + JSON.stringify({ title: 'Saved places', places: [
      { name: 'Library', address: '10 Main Street', source: 'Guide', lat: 37.5665, lon: 126.978 },
      { name: 'Museum', address: '20 Park Road', source: 'Guide', lat: 37.568, lon: 126.98 },
    ] }) + '\n```';
    writeFileSync(saved, JSON.stringify([{ role: 'assistant', content: answer }]));
    const { restorableChatMessages } = pwa(fileURLToPath(new URL('../../../../apps/pwa/src/lib/session-restore.ts', import.meta.url)));
    const { ChatMessageView } = pwa(fileURLToPath(new URL('../../../../apps/pwa/src/components/chat/ChatMessage.tsx', import.meta.url)));
    const names = ['navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    let tree: { root: Node; unmount(): void } | undefined;
    try {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'ko-KR', userAgent: '' } });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
      const restored = restorableChatMessages(JSON.parse(readFileSync(saved, 'utf8')), 0);
      assert.equal(restored.length, 1, `expected one saved answer, saw ${restored.length}`);
      await act(async () => { tree = create(createElement(ChatMessageView, { message: restored[0] })); });
      const find = (test: (node: Node) => boolean) => tree!.root.findAll((node) => typeof node.type === 'string' && test(node));
      const tiles = () => find((node) => 'data-elanous-map-tile' in node.props);
      const ground = () => find((node) => 'data-elanous-map-ground' in node.props)[0]?.props['data-elanous-map-ground'];
      const content = () => {
        const rows = find((node) => 'data-elanous-map-row' in node.props);
        assert.equal(rows.length, 2, `expected two rows, saw ${rows.length}`);
        assert.ok(textOf(rows[0]!).includes('Library') && textOf(rows[0]!).includes('10 Main Street'), `expected first name and address, saw ${textOf(rows[0]!)}`);
        assert.ok(textOf(rows[1]!).includes('Museum') && textOf(rows[1]!).includes('20 Park Road'), `expected second name and address, saw ${textOf(rows[1]!)}`);
        const pins = find((node) => 'data-elanous-map-pin' in node.props);
        assert.deepEqual(pins.map((pin) => pin.props['data-elanous-map-pin']), ['1', '2'], 'expected pins 1 and 2 at their points');
        assert.notDeepEqual(pins[0]!.props.style, pins[1]!.props.style, 'expected distinct pin positions');
      };
      assert.ok(tiles().length > 0, `expected picture requests, saw ${tiles().length}`);
      assert.equal(ground(), 'asked', `expected pending ground, saw ${ground()}`);
      content();
      ctx.recorder.step('E1 list and pins appear before the slow supplier answers');
      // source: 내부 문서 `MANUAL-chat-map-tiles`
      // wait-reason: a silent picture supplier must outlast the map's presentation deadline.
      await act(async () => { await Bun.sleep(3500); });
      assert.equal(ground(), 'missing', `expected missing ground, saw ${ground()}`);
      const notice = find((node) => 'data-elanous-map-missing' in node.props);
      assert.equal(notice.length, 1, `expected one sentence, saw ${notice.length}`);
      assert.equal(textOf(notice[0]!), '지도 그림을 못 받았어요', `expected missing-picture sentence, saw ${textOf(notice[0]!)}`);
      content();
      ctx.recorder.step('C1 saved names, addresses, rows and points remain with no picture');
      const oldTile = tiles()[0];
      await act(async () => { globalThis.dispatchEvent(new Event('online')); });
      assert.notEqual(tiles()[0], oldTile, 'expected online event to request new pictures, saw old picture');
      await act(async () => { for (const tile of tiles()) tile.props.onLoad(); });
      assert.equal(ground(), 'arrived', `expected recovered ground, saw ${ground()}`);
      assert.equal(find((node) => 'data-elanous-map-missing' in node.props).length, 0, 'expected no missing sentence after recovery');
      content();
      ctx.recorder.step('U1 silent supplier returns and the online event restores ground');
      return { ok: true } as const;
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      for (const [name, descriptor] of before) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  },
}];
