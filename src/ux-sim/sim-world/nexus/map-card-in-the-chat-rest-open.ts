// A stored answer enters the same session restoration and chat renderer used by the PWA.
import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { renderToStaticMarkup } = pwa('react-dom/server');
const componentPath = '../../../../apps/pwa/src/components/chat/ChatMessage';
const restorePath = '../../../../apps/pwa/src/lib/session-restore';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-CARD-IN-THE-CHAT-REST-OPEN',
  title: 'Numbered answer locations survive chat playback',
  async run(ctx) {
    const { ChatMessageView } = await import(componentPath);
    const { restorableChatMessages } = await import(restorePath);
    const render = (text: string, role = 'assistant') => {
      const restored = restorableChatMessages([{ role, content: text }], 0);
      return restored.length === 1 ? renderToStaticMarkup(createElement(ChatMessageView, { message: restored[0] })) : '';
    };
    const fence = (value: unknown) => `\`\`\`map\n${JSON.stringify(value)}\n\`\`\``;
    const hall = { name: 'Seoul City Hall', source: 'https://example.test/hall', lat: 37.5665, lon: 126.978 };
    const multiple = render(fence({ locations: [hall, { name: 'Station', source: 'https://example.test/station', lat: 37.5547, lon: 126.9707 }] }));
    const pins = [...multiple.matchAll(/data-elanous-map-pin="(\d)"[^>]*style="([^"]+)"/g)];
    if (pins.map((pin) => pin[1]).join() !== '1,2') return simWorldFailure(`expected pins 1,2; saw ${pins.map((pin) => pin[1]).join()}`);
    if (pins[0]![2] === pins[1]![2]) return simWorldFailure('distinct locations lack distinct map positions');
    const rows = [...multiple.matchAll(/data-elanous-map-row-pin="(\d)"/g)].map((row) => row[1]).join();
    if (rows !== '1,2') return simWorldFailure(`expected rows 1,2; saw ${rows}`);
    const single = render(fence(hall));
    // Zoom 16 is street level; the picture that holds this point was worked out apart from the product.
    if (!single.includes('https://tile.openstreetmap.org/16/55883/25378.png')) return simWorldFailure('single location lacks its street-level picture');
    if (!single.includes('Seoul City Hall')) return simWorldFailure('played answer map missing');
    if (render(fence({ ...hall, lat: 91 })).includes('data-elanous-map-pin=')) return simWorldFailure('an impossible position got a pin');
    if (render(fence({ ...hall, source: '' })).includes('data-elanous-map-pin=')) return simWorldFailure('a place without a source got a pin');
    if (render(fence(hall), 'user').includes('data-elanous-chat-map=')) return simWorldFailure('user source was rendered as a map');
    ctx.recorder.event('chat.map-playback', { numbered: true, streetZoom: true, restored: true });
    return { ok: true } as const;
  },
}];
