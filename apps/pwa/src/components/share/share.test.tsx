// SHARE-INTO-CHAT-AND-ROOM — the card where it arrived, in a room and in a chat.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ChatHistory } from '@/components/chat/ChatHistory';
import { ChatMessageView } from '@/components/chat/ChatMessage';
import { newUserMessage } from '@/lib/chat-runtime';
import { saidWith, offeredAsk } from '../../../../../src/share/shared-thing';
import { screenWords } from '@/lib/screen-words';
import { SharedCards } from './SharedCards';

const daemon = { config: { baseUrl: '', token: '', provider: '' }, client: {}, sessionId: 's', setConfig: () => {}, setSessionId: () => {} } as never;
const draw = (el: React.ReactElement): string => renderToStaticMarkup(createElement(DaemonContext.Provider, { value: daemon }, el));
const own = Object.getOwnPropertyDescriptor(navigator, 'language');
beforeEach(() => { Object.defineProperty(navigator, 'language', { value: 'ko-KR', configurable: true }); });
afterEach(() => { if (own) Object.defineProperty(navigator, 'language', own); else Reflect.deleteProperty(navigator, 'language'); });

test('a screen of the app opens only for the person who shared it; a web page for everybody', () => {
  const design = [{ kind: 'design' as const, title: '컵 포스터', href: '/design/studio?board=b1' }];
  expect(draw(<SharedCards things={design} mine />)).toContain('/design/studio?board=b1');
  expect(draw(<SharedCards things={design} mine={false} />)).not.toContain('/design/studio');
  const beside = draw(<SharedCards things={design} mine onBeside={() => {}} />);
  expect(beside).toContain('data-el="shared.open"');
  expect(beside).not.toContain('href=');
  expect(draw(<SharedCards things={design} mine={false} onBeside={() => {}} />)).not.toContain('shared.open');
  const page = draw(<SharedCards things={[{ kind: 'page', title: 'Cups', url: 'https://a.test/c' }]} mine={false} />);
  expect(page).toContain('href="https://a.test/c"');
  expect(page).toContain('a.test');
});

test('a chat line with a shared thing is drawn as the words of the person and a card, not as the quoted text', () => {
  const html = draw(<ChatMessageView message={newUserMessage(saidWith('어때?', [{ kind: 'page', title: 'Cups', text: 'nice' }]))} />);
  expect(html).toContain('data-el="shared.card"');
  expect(html).toContain('어때?');
  expect(html).not.toContain('Shared by the person');
  expect(html).not.toContain('kind: page');
});

test('SHARED-PICTURE-ASKS: a thing without a word is asked about once, with three presses, and never after words', () => {
  const picture = { kind: 'picture' as const, title: '사진 · 17:18' };
  const chat = (text: string, more: ReturnType<typeof newUserMessage>[] = [], pending = false) => draw(<ChatHistory messages={[newUserMessage(text), ...more]} pending={pending} onNextStep={() => {}} />);
  // A page drawn on the server speaks English; the same words in Korean are asked of the words themselves.
  const html = chat(saidWith('', [picture]));
  for (const line of ['Describe it', 'Copy its words', 'Translate it', 'Summarize it', 'Only the key points']) expect(offeredAsk(screenWords(line, true))).toBe(true);
  expect(html).toContain('What shall I do with this picture?');
  for (const line of ['Describe it', 'Copy its words', 'Translate it']) expect(html).toContain(line);
  expect(html).not.toContain('Shared by the person');
  expect(chat(saidWith('', [{ kind: 'page', title: 'Cups', url: 'https://a.test/c' }]))).toContain('Summarize it');
  // Each of them is known to the names of chats, or a list fills up with «설명해 줘».
  for (const kind of ['picture', 'page'] as const) {
    const offered = [...chat(saidWith('', [{ kind, title: 'Cups' }])).split('data-el="shared.asks"')[1]!.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]!).slice(0, 3);
    expect(offered.map(offeredAsk)).toEqual([true, true, true]);
  }
  for (const other of [chat(saidWith('어때?', [picture])), chat(saidWith('', [picture]), [newUserMessage('설명해 줘')]), chat(saidWith('', [picture]), [], true), chat('안녕')]) expect(other).not.toContain('shared.asks');
});

test('what the phone knew about a captured screen is one small line under the picture, not a second card', () => {
  const size = 'made up'.length;
  const html = draw(<ChatMessageView message={newUserMessage(saidWith('이거 왜 이래?', [
    { kind: 'picture', title: '화면', file: { id: 'att-m1-ab12', type: 'image/png', size, name: 'screen.png' } },
    { kind: 'file', title: '화면 정보', file: { id: 'att-m1-cd34', type: 'application/json', size, name: 'phone-screen.json' } },
  ]))} />);
  expect(html.split('data-el="shared.card"').length - 1).toBe(1);
  expect(html).toContain('data-el="shared.facts"');
  expect(html).not.toContain('phone-screen.json');
});

test('a map place is drawn with its address and a maps action', () => {
  const html = draw(<ChatMessageView message={newUserMessage(saidWith('', [{ kind: 'place', title: 'Blue Cafe', placeAddress: '12 Main Street', url: 'https://maps.apple.com/?q=Blue+Cafe&address=12+Main+Street&lat=37.5&lng=127.0' }]))} />);
  expect(html).toContain('data-kind="place"');
  expect(html).toContain('data-el="shared.place-map"');
  expect(html).toContain('data-elanous-map-pin="1"');
  expect(html).toContain('Blue Cafe');
  expect(html).toContain('12 Main Street');
  expect(html).toContain('Open in maps');
  expect(screenWords('Open in maps', true)).toBe('지도에서 열기');
});

test('a place without a point remains the same card without a guessed map pin', () => {
  const html = draw(<ChatMessageView message={newUserMessage(saidWith('', [{ kind: 'place', title: 'Blue Cafe', placeAddress: '12 Main Street', url: 'https://maps.apple.com/?q=Blue+Cafe&address=12+Main+Street' }]))} />);
  expect(html).toContain('data-kind="place"');
  expect(html).not.toContain('data-el="shared.place-map"');
  expect(html).not.toContain('data-elanous-map-pin=');
});
