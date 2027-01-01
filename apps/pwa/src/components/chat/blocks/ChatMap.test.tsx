import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { ChatMap } from './ChatMap';
import { AnswerArriving, AnswerStopped } from './ChatDiagram';
import { CHAT_MAP_ATTRIBUTION } from '../../../../../../src/domains/chat-map';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'CustomEvent'] as const;
const before = Object.fromEntries(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let host: HTMLElement;
let root: import('react-dom/client').Root;
let lang = 'ko-KR';

beforeAll(async () => {
  const { window } = parseHTML('<!doctype html><html lang="ko"><body><div id="root"></div></body></html>');
  for (const key of names) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value:
        key === 'window'
          ? window
          : key === 'navigator'
            ? { get language() { return lang; }, userAgent: '' }
            : (window as unknown as Record<string, unknown>)[key],
    });
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
}, 60_000);

beforeEach(async () => {
  lang = 'ko-KR';
  await act(async () => {
    root.render(null);
  });
});

afterAll(async () => {
  await act(async () => {
    root.unmount();
  });
  for (const key of names) {
    const was = before[key];
    if (was) Object.defineProperty(globalThis, key, was);
    else Reflect.deleteProperty(globalThis, key);
  }
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

const THREE_PLACES = [
  'title: 광화문 근처 찻집',
  'kind: places',
  'places:',
  '  - name: 다원',
  '    address: 종로구 삼청로 14',
  '    source: OpenStreetMap',
  '    note: 조용한 마당이 있어요',
  '    lat: 37.5812',
  '    lng: 126.9815',
  '  - name: 차뜰',
  '    address: 종로구 북촌로11나길 26',
  '    source: OpenStreetMap',
  '    note: 한옥 창가 자리가 좋아요',
  '    lat: 37.5829',
  '    lng: 126.9838',
  '  - name: 오설록',
  '    address: 종로구 인사동길 45',
  '    source: OpenStreetMap',
  '    note: 녹차 디저트가 다양해요',
  '    lat: 37.5744',
  '    lng: 126.9849',
].join('\n');

test('three verified places render three numbered pins, three rows, and attribution', async () => {
  await act(async () => {
    root.render(
      <ChatMap text={THREE_PLACES} />,
    );
  });

  const card = host.querySelector('[data-elanous-chat-map="card"]');
  expect(card).not.toBeNull();
  expect(card!.getAttribute('data-elanous-map-kind')).toBe('places');
  const pins = [...host.querySelectorAll('[data-elanous-map-pin]')].map((el) => el.textContent);
  expect(pins).toEqual(['1', '2', '3']);
  const rows = [...host.querySelectorAll('[data-elanous-map-row]')];
  expect(rows).toHaveLength(3);
  expect(rows[0]!.textContent).toContain('다원');
  expect(rows[0]!.textContent).toContain('종로구 삼청로 14');
  expect(rows[0]!.textContent).toContain('조용한 마당이 있어요');
  expect(host.querySelector('[data-elanous-map-attribution]')!.textContent).toBe(CHAT_MAP_ATTRIBUTION);
});

const tiles = () => [...host.querySelectorAll('[data-elanous-map-tile]')] as HTMLImageElement[];
// The browser half (what the map source answered) is said through the handlers React put on the pictures.
const say = (tile: HTMLImageElement, what: 'onLoad' | 'onError') => {
  const props = Object.entries(tile).find(([key]) => key.startsWith('__reactProps'))![1] as Record<string, (event: unknown) => void>;
  props[what]!({ currentTarget: tile });
};
const show = (text: string) => act(async () => { root.render(<ChatMap key={text} text={text} />); });

test('the map is pictures of the named source, asked for by the page itself', async () => {
  await show(THREE_PLACES);
  expect(tiles().length).toBeGreaterThan(1); // source: #64651
  for (const tile of tiles()) {
    expect(tile.getAttribute('src')).toMatch(/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
    expect(tile.getAttribute('referrerpolicy') ?? tile.getAttribute('referrerPolicy')).toBe('strict-origin-when-cross-origin'); // without the page's address the source sends a «blocked» picture
  }
  expect(host.querySelector('[data-elanous-map-missing]')).toBeNull();
});

test('without the internet the list and the pins stay with one line why; the map is asked again when the connection is back', async () => {
  await show(THREE_PLACES);
  await act(async () => { for (const tile of tiles()) say(tile, 'onError'); });
  expect(host.querySelector('[data-elanous-map-missing]')!.textContent).toBe('지도 그림을 못 받았어요');
  expect(host.querySelectorAll('[data-elanous-map-pin]')).toHaveLength(3);
  expect(host.querySelectorAll('[data-elanous-map-row]')).toHaveLength(3);
  const previousTile = tiles()[0];
  await act(async () => { globalThis.dispatchEvent(new (before.CustomEvent!.value)('online')); });
  expect(tiles()[0]).not.toBe(previousTile);
  await act(async () => { for (const tile of tiles()) say(tile, 'onLoad'); });
  expect(host.querySelector('[data-elanous-map-missing]')).toBeNull();
  expect(host.querySelector('[data-elanous-map-ground]')!.getAttribute('data-elanous-map-ground')).toBe('arrived');
});

test('a silent picture source leaves the list and pins visible and reports the missing ground', async () => {
  await show(THREE_PLACES);
  expect(host.querySelectorAll('[data-elanous-map-row]')).toHaveLength(3);
  // source: 내부 문서 `MANUAL-chat-map-tiles`
  // Wait for the picture deadline when the supplier never responds.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 3500)); });
  expect(host.querySelector('[data-elanous-map-missing]')?.textContent).toBe('지도 그림을 못 받았어요');
  expect(host.querySelectorAll('[data-elanous-map-pin]')).toHaveLength(3);
  expect(host.textContent).toContain('종로구 삼청로 14');
});

test('a place without a source or a point is listed with the reason and gets no pin; no pinned place means no map', async () => {
  await show(JSON.stringify({ places: [
    { name: '가', source: 'https://example.test/guide?q=1', lat: 37.5665, lon: 126.978 },
    { name: '나', lat: 37.5667, lon: 126.979 },
    { name: '다', source: '동네 안내 글' },
  ] }));
  expect([...host.querySelectorAll('[data-elanous-map-pin]')].map((el) => el.textContent)).toEqual(['1']);
  const rows = [...host.querySelectorAll('[data-elanous-map-row]')].map((el) => el.textContent);
  expect(rows[0]).toContain('출처: example.test');
  expect(rows[1]).toContain('출처가 없어 지도에 놓지 않았어요');
  expect(rows[2]).toContain('출처: 동네 안내 글 · 위치를 몰라 지도에 놓지 않았어요');
  await show(JSON.stringify({ name: '나', lat: 37.5667, lon: 126.979 }));
  expect(host.querySelector('[data-elanous-map-viewport]')).toBeNull();
  expect(host.querySelectorAll('[data-elanous-map-row]')).toHaveLength(1);
});

test('streaming block shows waiting notice without half map; malformed block falls back to plain list', async () => {
  await act(async () => {
    root.render(
      <AnswerArriving.Provider value={true}>
        <AnswerStopped.Provider value={false}>
          <ChatMap text="places:\n  - name: 다" />
        </AnswerStopped.Provider>
      </AnswerArriving.Provider>,
    );
  });

  expect(host.querySelector('[data-elanous-chat-map="waiting"]')).not.toBeNull();
  expect(host.querySelector('[data-elanous-map-viewport]')).toBeNull();

  await act(async () => {
    root.render(
      <ChatMap
        text={[
          'places: [broken',
          '  - name: 다원',
          '    address: 삼청로 14',
        ].join('\n')}
      />,
    );
  });

  expect(host.querySelector('[data-elanous-chat-map="fallback"]')).not.toBeNull();
  expect(host.querySelector('[data-elanous-map-viewport]')).toBeNull();
  expect(host.textContent).toContain('다원');
  expect(host.innerHTML).not.toContain('text-red-');
  expect(host.innerHTML).not.toContain('text-destructive');
});

test('caps at 12 places with overflow count', async () => {
  const many = Array.from({ length: 14 }, (_, i) =>
    `  - name: Place ${i + 1}\n    source: OSM\n    lat: ${37.5 + i * 0.001}\n    lng: ${126.9 + i * 0.001}`,
  ).join('\n');

  await act(async () => {
    root.render(
      <ChatMap text={`kind: route\nplaces:\n${many}`} />,
    );
  });

  expect(host.querySelectorAll('[data-elanous-map-row]')).toHaveLength(12);
  expect(host.querySelector('[data-elanous-map-overflow]')!.textContent).toBe('2곳 더 있어요');
});

test('large map wheel pans and control-wheel zooms without scrolling its parent', async () => {
  await show(THREE_PLACES);
  const small = host.querySelector('[data-elanous-map-viewport]')!;
  await act(async () => { small.dispatchEvent(new Event('click', { bubbles: true })); });
  const large = document.querySelector('[data-elanous-map-large] [data-elanous-map-viewport]')!;
  expect(large).not.toBeNull();
  const tile = () => large.querySelector('[data-elanous-map-tile]') as HTMLElement;
  const before = tile().style.top;
  const wheel = (deltaY: number, ctrlKey: boolean) => {
    const event = new Event('wheel', { bubbles: true, cancelable: true });
    Object.assign(event, { deltaX: 0, deltaY, ctrlKey });
    large.dispatchEvent(event);
    return event;
  };
  let pan!: Event;
  await act(async () => { pan = wheel(40, false); }); // source: 내부 문서 `SIMKIT`
  expect(pan.defaultPrevented).toBe(true);
  expect(tile().style.top).not.toBe(before);
  const zoom = large.getAttribute('data-elanous-map-zoom');
  await act(async () => { wheel(-40, true); }); // source: 내부 문서 `SIMKIT`
  expect(large.getAttribute('data-elanous-map-zoom')).not.toBe(zoom);
});
