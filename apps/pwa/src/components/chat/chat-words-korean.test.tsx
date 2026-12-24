// CHAT-WORDS-KOREAN — the browser card and the project panel speak the language of the device, in both languages.
import { afterEach, describe, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { browserFactsFromOutput } from '@/lib/browser-activity';
import type { ChatBlock, ChatMessage } from '@/lib/chat-runtime';
import { ChatMessageView } from './ChatMessage';
import { ChatQueueChips } from './ChatQueueChips';
import { ProjectKnowledgeAside } from './ProjectKnowledgeAside';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const own = Object.getOwnPropertyDescriptor(navigator, 'language');
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
  if (own) Object.defineProperty(navigator, 'language', own); else Reflect.deleteProperty(navigator, 'language');
});
const speak = (language: string) => Object.defineProperty(navigator, 'language', { configurable: true, value: language });
const shown = () => JSON.stringify(tree!.toJSON());

const step = (id: string, name: string, status: 'running' | 'done' | 'error', more: Partial<Extract<ChatBlock, { kind: 'tool_use' }>> = {}): ChatBlock =>
  ({ kind: 'tool_use', id, name: `desktop_browser_${name}`, status, startedAt: 1, ...more });
const message = (blocks: ChatBlock[], streaming: boolean): ChatMessage =>
  ({ id: 'm', role: 'assistant', timestamp: 0, text: '', streaming, blocks }) as ChatMessage;

describe('the browser card', () => {
  const working = message([step('o', 'open', 'done', { args: { url: 'https://shop.example/' }, endedAt: 2 }), step('s', 'snapshot', 'running')], true);
  const handed = message([step('h', 'handoff', 'done', { endedAt: 2, browser: browserFactsFromOutput({ url: 'https://shop.example/', handoff: { mode: 'handed-off' } }, 1)! })], true);
  for (const { language, line, stop, needs, go } of [
    { language: 'ko-KR', line: '브라우저를 쓰는 중 · 페이지 읽기', stop: '멈추기', needs: '직접 하셔야 할 일이 있습니다', go: '브라우저를 열어 이어서 하기' },
    { language: 'en-US', line: 'Using browser · Read the page', stop: 'Stop', needs: 'The page needs you', go: 'Open browser to continue' },
  ]) {
    test(`${language}: the running step, Stop, and the page that needs the person`, async () => {
      speak(language);
      await act(async () => { tree = create(<ChatMessageView message={working} minimal />); });
      expect(shown()).toContain(line);
      expect(shown()).toContain(`"${stop}"`);
      await act(async () => { tree!.update(<ChatMessageView message={handed} minimal />); });
      expect(shown()).toContain(needs);
      expect(shown()).toContain(go);
    });
  }

  test('a step that failed says so in Korean, and the person’s own words stay as they were given', async () => {
    speak('ko-KR');
    await act(async () => { tree = create(<ChatMessageView message={message([
      step('c', 'click', 'error', { args: { note: 'Buy now' }, endedAt: 2, failure: 'timeout' }),
    ], true)} minimal />); });
    expect(shown()).toContain('누르기: Buy now · 제시간에 답이 없었습니다');
  });
});

describe('the folded work line', () => {
  for (const { language, line } of [
    { language: 'ko-KR', line: '대화에서 한 일 · 2 · 도구 · 진행 중' },
    { language: 'en-US', line: 'Chat work · 2 · Tool · Running' },
  ]) {
    test(language, async () => {
      speak(language);
      await act(async () => { tree = create(<ChatQueueChips queue={[]} onRemove={() => {}} onClear={() => {}} messages={[message([step('a', 'open', 'done'), { kind: 'tool_use', id: 'b', name: '', status: 'running' } as ChatBlock], true)]} />); });
      expect(tree!.root.findByType('summary').children.join('')).toBe(line);
    });
  }
});

describe('the project panel', () => {
  const view = { instructions: 'likes tea', entries: [], contextFiles: [], totals: { files: 0, chunks: 0, bytes: 0 } };
  const client = { fetchResponse: async () => new Response(JSON.stringify(view), { status: 200, headers: { 'content-type': 'application/json' } }) };
  const daemon = { client } as unknown as Parameters<typeof DaemonContext.Provider>[0]['value'];
  for (const { language, closed, title, edit, save } of [
    { language: 'ko-KR', closed: '엘라누스가 아는 것', title: '이 프로젝트에서 엘라누스가 아는 것', edit: '고치기', save: '저장' },
    { language: 'en-US', closed: 'What Elanous knows', title: 'What Elanous knows here', edit: 'Edit', save: 'Save' },
  ]) {
    test(`${language}: closed, open, and editing a line`, async () => {
      speak(language);
      await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ProjectKnowledgeAside projectId="p1" /></DaemonContext.Provider>); });
      const button = (label: string) => tree!.root.findAll((n) => n.type === 'button' && n.children.includes(label))[0]!;
      await act(async () => { button(closed).props.onClick(); });
      expect(tree!.root.findByType('aside').props['aria-label']).toBe(title);
      await act(async () => { button(edit).props.onClick(); });
      expect(button(save)).toBeDefined();
    });
  }
});
