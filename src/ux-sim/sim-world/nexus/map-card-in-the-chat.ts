// MAP-CARD-IN-THE-CHAT — An answer with places shows one card: a small map and its list.
// Drives the shipped ChatMessageView with nothing put into it: the only thing played is the answer of the map source to each
// picture the card itself asks for (arrived / did not arrive). Until 12-31 the scene handed the card a made-up map program, so it
// was green while the app had none and a person saw only the list.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mapLogSummary, readMapBlock } from '../../../domains/chat-map.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
const component = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/components/${file}`, import.meta.url)));

interface Node {
  type: unknown;
  props: Record<string, any>;
  children: Array<Node | string>;
  findAll(test: (node: Node) => boolean): Node[];
}

const THREE_PLACES_BLOCK = [
  '```map',
  'title: Tea houses near Gwanghwamun',
  'kind: places',
  'places:',
  '  - name: Dawon',
  '    address: 14 Samcheong-ro',
  '    source: OpenStreetMap',
  '    note: Quiet courtyard',
  '    lat: 37.5812',
  '    lng: 126.9815',
  '  - name: Cha-teul',
  '    address: 26 Bukchon-ro',
  '    source: OpenStreetMap',
  '    note: Hanok view',
  '    lat: 37.5829',
  '    lng: 126.9838',
  '  - name: Osulloc',
  '    address: 45 Insadong-gil',
  '    source: OpenStreetMap',
  '    note: Green tea desserts',
  '    lat: 37.5744',
  '    lng: 126.9849',
  '```',
].join('\n');

const ONE_PLACE_BLOCK = [
  '```map',
  'title: Seoul City Hall',
  'kind: area',
  'places:',
  '  - name: Seoul City Hall',
  '    address: 110 Sejong-daero',
  '    source: OpenStreetMap',
  '    note: Main entrance',
  '    lat: 37.5665',
  '    lng: 126.978',
  '```',
].join('\n');

const BROKEN_BLOCK = [
  '```map',
  'places: [unclosed',
  '  - name: Dawon',
  '    address: 14 Samcheong-ro',
  '  - name: Cha-teul',
  '    address: 26 Bukchon-ro',
  '```',
].join('\n');

function textOf(node: Node): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAP-CARD-IN-THE-CHAT',
    title: 'An answer with places shows one card: a small map and its list',
    async run(ctx) {
      const { ChatMessageView } = component('chat/ChatMessage.tsx');
      const kept = ['navigator', 'IS_REACT_ACT_ENVIRONMENT'].map((name) => [
        name,
        Object.getOwnPropertyDescriptor(globalThis, name),
      ] as const);
      let tree: { root: Node; unmount(): void } | undefined;

      try {
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          writable: true,
          value: { language: 'ko-KR', userAgent: '' },
        });
        Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
          configurable: true,
          writable: true,
          value: true,
        });

        const renderMessage = async (
          message: { id: string; role: 'assistant' | 'user'; text: string; timestamp: number; streaming?: boolean },
        ) => {
          const wrapped = createElement(ChatMessageView, { key: message.id, message });
          await act(async () => {
            if (!tree) tree = create(wrapped) as { root: Node; unmount(): void };
            else (tree as unknown as { update(el: unknown): void }).update(wrapped);
          });
          await act(async () => {
            await Promise.resolve();
          });
        };

        const findAll = (pred: (node: Node) => boolean): Node[] =>
          tree!.root.findAll((node) => typeof node.type === 'string' && pred(node));
        const pictures = () => findAll((n) => n.type === 'img' && 'data-elanous-map-tile' in n.props);
        const answer = async (what: 'onLoad' | 'onError') => {
          await act(async () => { for (const picture of pictures()) picture.props[what]({ currentTarget: undefined }); });
        };
        const ground = () => findAll((n) => 'data-elanous-map-ground' in n.props)[0]?.props['data-elanous-map-ground'];

        // E1: A block that is still being written shows no half map.
        await renderMessage({
          id: 'm-stream',
          role: 'assistant',
          text: 'Here are places:\n\n```map\nplaces:\n  - name: Daw',
          timestamp: 1,
          streaming: true,
        });
        assert.equal(findAll((n) => n.props['data-elanous-chat-map'] === 'waiting').length, 1, 'E1: streaming map waits');
        assert.equal(findAll((n) => 'data-elanous-map-viewport' in n.props).length, 0, 'E1: no half map while streaming');
        ctx.recorder.step('E1 streaming map shows waiting notice without half map');

        // C1 + U1: A played answer with a map block arrives in chat with three checked places -> 3 numbered pins + 3 rows.
        await renderMessage({
          id: 'm-three',
          role: 'assistant',
          text: `Here are three tea houses.\n\n${THREE_PLACES_BLOCK}`,
          timestamp: 2,
          streaming: false,
        });
        const card = findAll((n) => n.props['data-elanous-chat-map'] === 'card');
        assert.equal(card.length, 1, 'U1: renders one map card in chat');
        const rows = findAll((n) => 'data-elanous-map-row' in n.props);
        assert.equal(rows.length, 3, 'C1: renders three rows');
        assert.deepEqual(
          rows.map((r) => r.props['data-elanous-map-row-pin']),
          ['1', '2', '3'],
          'C1: rows carry numbers 1, 2, 3',
        );
        assert.ok(textOf(rows[0]!).includes('Dawon') && textOf(rows[0]!).includes('14 Samcheong-ro') && textOf(rows[0]!).includes('Quiet courtyard'));
        // The map itself: the card asks the source for pictures, by itself. A card without them is a list with an empty box.
        const asked = pictures().map((n) => String(n.props.src));
        assert.ok(asked.length >= 2, `expected the card to ask for the pictures of a map; it asked for ${asked.length}`);
        for (const url of asked) assert.match(url, /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
        const attribution = findAll((n) => 'data-elanous-map-attribution' in n.props);
        assert.equal(textOf(attribution[0]!), '© OpenStreetMap contributors');
        assert.equal(ground(), 'asked', 'no word about a map before the source has answered');
        await answer('onLoad');
        assert.equal(ground(), 'arrived', 'the map stands when its pictures have arrived');
        const pins = findAll((n) => 'data-elanous-map-pin' in n.props);
        assert.deepEqual(pins.map((n) => n.props['data-elanous-map-pin']), ['1', '2', '3'], 'C1: pins carry the numbers of the rows');
        for (const pin of pins) assert.ok(pin.props.style.left > 0 && pin.props.style.left < 512 && pin.props.style.top > 0 && pin.props.style.top < 208, 'all pins fit into the first view');
        ctx.recorder.step('C1/U1 three verified places render one card with three pins and three rows');

        // E2: One place only -> map stands at street level (zoom 15, no fitBounds).
        await renderMessage({ id: 'm-one', role: 'assistant', text: `One place:\n\n${ONE_PLACE_BLOCK}`, timestamp: 3, streaming: false });
        // Worked out apart from the product: at zoom 16 this point lies in picture 55883/25378, 164 points from its left and 247 from its top.
        const under = pictures().find((n) => n.props.src === 'https://tile.openstreetmap.org/16/55883/25378.png');
        assert.ok(under, 'E2: the street-level picture under the place is asked for');
        const only = findAll((n) => 'data-elanous-map-pin' in n.props)[0]!;
        assert.ok(Math.abs(only.props.style.left - under.props.style.left - 163.7) < 1 && Math.abs(only.props.style.top - under.props.style.top - 247.3) < 1,
          'E2: the pin stands on its point of the picture');
        ctx.recorder.step('E2 single place stands at street-level zoom');

        // No internet: the list and the pin stay, one plain line says why.
        await answer('onError');
        assert.equal(ground(), 'missing');
        assert.equal(textOf(findAll((n) => 'data-elanous-map-missing' in n.props)[0]!), '지도 그림을 못 받았어요');
        assert.equal(findAll((n) => 'data-elanous-map-row' in n.props).length, 1, 'the list stays without a map');
        ctx.recorder.step('without the map source the list stays with one line why');

        // Broken block falls back to plain list without red error.
        await renderMessage({
          id: 'm-broken',
          role: 'assistant',
          text: BROKEN_BLOCK,
          timestamp: 4,
          streaming: false,
        });
        assert.equal(findAll((n) => n.props['data-elanous-chat-map'] === 'fallback').length, 1, 'broken block shows fallback list');
        assert.equal(findAll((n) => 'data-elanous-map-viewport' in n.props).length, 0, 'broken block shows no map');
        assert.equal(findAll((n) => 'data-elanous-map-row' in n.props).length, 2, 'broken block lists extracted places');

        // Privacy-safe log summary check.
        const summary = mapLogSummary(readMapBlock(THREE_PLACES_BLOCK.replace(/^```map\n|\n```$/g, '')));
        assert.equal(JSON.stringify(summary).includes('Dawon'), false, 'no place name in log summary');

        ctx.recorder.event('simkit.metric', { completed: 1, hints: 0, placeCount: 3 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'MAP-CARD-IN-THE-CHAT');
      } finally {
        if (tree) {
          await act(async () => {
            tree!.unmount();
          });
        }
        for (const [name, was] of kept) {
          if (was) Object.defineProperty(globalThis, name, was);
          else Reflect.deleteProperty(globalThis, name);
        }
      }
    },
  },
];
