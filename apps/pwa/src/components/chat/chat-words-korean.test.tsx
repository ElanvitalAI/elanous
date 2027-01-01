// CHAT-WORDS-KOREAN — the browser card and the project panel speak the language of the device, in both languages.
import { afterEach, describe, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { browserFactsFromOutput } from '@/lib/browser-activity';
import type { ChatBlock, ChatMessage } from '@/lib/chat-runtime';
import { ChatDropOverlay } from './ChatDropOverlay';
import { ChatErrorBoundary } from './ChatErrorBoundary';
import { ChatMessageView } from './ChatMessage';
import { DeployConfirmCard } from './DeployConfirmCard';
import { DeployResultCard } from './DeployResultCard';
import { DeviceConnectCard } from './DeviceConnectCard';
import { TurnWork } from './TurnWork';
import { MobileChatStatus } from './MobileChatStatus';
import { ProjectKnowledgeAside } from './ProjectKnowledgeAside';
import { SessionDeleteConfirm } from './SessionDeleteConfirm';
import { SessionIdChip } from './SessionIdChip';
import { SessionPill } from './SessionPill';
import { TerminalRunWidget } from './blocks/TerminalRunWidget';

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

describe('CHAT-SPEAKS-THE-SCREENS-LANGUAGE: windows of the chat that were fixed Korean', () => {
  const Broken = () => { throw new Error('broken'); };
  const nothing = () => {};
  const session = { id: 's', msgCount: 3, lastMsgPreview: null } as never;
  const run = { sessionId: 's', state: 'running', body: 'shell', title: 'x', step: { i: 1, n: 2 }, tail: [], commands: [{ cmd: 'ls', exit: 0, ms: null }], artifacts: [], recording: 'r', approval: null } as never;
  const windows: Array<[string, React.ReactElement, string]> = [
    ['delete', <SessionDeleteConfirm open session={session} onCancel={nothing} onConfirm={nothing} error="x" />, '대화 지우기'],
    ['publish', <DeployConfirmCard question="?" onYes={nothing} onNo={nothing} />, '공개 배포 확인'],
    ['published', <DeployResultCard result={{ status: 'published' } as never} />, '공개 배포 완료'],
    ['broken', <ChatErrorBoundary><Broken /></ChatErrorBoundary>, '대화를 열지 못했습니다'],
    ['not connected', <DeviceConnectCard />, '이 기기는 아직 연결되지 않았어요.'],
    ['drop', <ChatDropOverlay />, '여기에 놓으면 첨부'],
    ['drop, local notes', <ChatDropOverlay local />, '파일당 100KB'],
    ['phone line', <MobileChatStatus activity={{ kind: 'quiet' } as never} decisions={1} menu={null} />, '지금 하는 중'],
    ['conversation id', <SessionIdChip sessionId="0123456789" source="pill" />, '대화 ID 전체'],
    ['terminal run', <TerminalRunWidget data={run} />, '멈추기'],
  ];
  for (const [name, element, korean] of windows) test(name, async () => {
    const quiet = console.error;
    console.error = nothing; // the broken page is meant to break
    const page = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { addEventListener: nothing, removeEventListener: nothing } });
    try {
      speak('en-US');
      await act(async () => { tree = create(element); });
      expect(shown()).not.toMatch(/[가-힣]/u);
      await act(async () => { tree!.unmount(); });
      speak('ko-KR');
      await act(async () => { tree = create(element); });
      expect(shown()).toContain(korean);
      await act(async () => { tree!.unmount(); });
      tree = undefined;
    } finally {
      console.error = quiet;
      if (page) Object.defineProperty(globalThis, 'document', page); else Reflect.deleteProperty(globalThis, 'document');
    }
  });
});

// What a screen reader says: the names are not drawn, so the text of the page does not prove them.
describe('names read out by a screen reader', () => {
  const run = { sessionId: 's', state: 'running', body: 'shell', title: 'x', step: { i: 1, n: 2 }, tail: ['ok'], commands: [{ cmd: 'ls', exit: 0, ms: null }], artifacts: [], recording: 'r', approval: null } as never;
  for (const [language, output, commands, made, menu, copy] of [
    ['en-US', 'Terminal output', 'Commands', 'Artifacts', 'Conversation menu', 'Copy chat ID'],
    ['ko-KR', '터미널 출력', '명령', '만든 것', '대화 메뉴', '대화 ID 복사'],
  ] as const) test(language, async () => {
    speak(language);
    await act(async () => { tree = create(<TerminalRunWidget data={run} />); });
    expect(tree!.root.findByType('pre').props['aria-label']).toBe(output);
    expect(tree!.root.findAllByType('ul').map((list) => list.props['aria-label'])).toEqual([commands, made]);
    await act(async () => { tree!.unmount(); });
    const daemon = { client: { fetchResponse: async () => new Response('{}', { status: 200 }) }, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'abc', setSessionId: () => {}, setConfig: () => {} } as never;
    const page = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { addEventListener: () => {}, removeEventListener: () => {} } });
    try {
      await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><SessionPill sessionId="abc" setSessionId={() => {}} /></DaemonContext.Provider>); });
      await act(async () => { tree!.root.findAllByType('button').find((button) => button.props['aria-label'] === menu)!.props.onClick(); });
      expect(tree!.root.findByProps({ 'data-elanous-action': 'session-id-copy-dropdown' }).props['aria-label']).toBe(copy);
      await act(async () => { tree!.unmount(); });
      tree = undefined;
    } finally {
      if (page) Object.defineProperty(globalThis, 'document', page); else Reflect.deleteProperty(globalThis, 'document');
    }
  });
});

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
  for (const { language, line, steps } of [
    { language: 'ko-KR', line: '작업 내용', steps: ['파일 읽기', '작업'] },
    { language: 'en-US', line: 'What was done', steps: ['Read a file', 'Did a step'] },
  ]) {
    test(language, async () => {
      speak(language);
      await act(async () => { tree = create(<TurnWork turn={[message([{ kind: 'tool_use', id: 'a', name: 'Read', status: 'done' } as ChatBlock, { kind: 'tool_use', id: 'b', name: '', status: 'running' } as ChatBlock], false)]} />); });
      expect(tree!.root.findByType('summary').children[0]).toBe(line);
      const shown = JSON.stringify(tree!.toJSON());
      for (const words of steps) expect(shown).toContain(words);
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
