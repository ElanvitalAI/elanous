// Exercise the real chat screen entry with a closed fake desktop service.
import { createChatScreenEntry } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { createRequire } from 'node:module';
import { ScreenStartCard } from '../../../../apps/pwa/src/components/chat/ScreenStartCard.js';
import type { ScreenStartPrompt } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { OutputCardView } from '../../../../apps/pwa/src/components/chat/blocks/OutputCardView.js';
import { stoppedCard } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { buildFileCard } from '../../../rtcu/screen-entry.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCREEN-ANSWERS-IN-MY-LANGUAGE',
  title: 'A closed screen service answers in the viewer language',
  async run(ctx) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
      for (const [language, expected] of [
        ['ko-KR', '이 컴퓨터에서 화면 조작이 꺼져 있습니다.'],
        ['en-US', 'Screen control is off on this computer.'],
      ]) {
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language, platform: 'Win32' } });
        const messages: string[] = [];
        let calls = 0;
        const gate = createChatScreenEntry({
          isDesktop: true, sessionId: 'test',
          acp: { send: async () => { calls++; return { ok: false, reason: 'closed', message: 'Screen control is off on this computer.' }; } },
          providers: { screen: 'local', voice: 'local' }, consent: { granted: () => false, grant() {} },
          askStart: async () => { throw new Error('closed service must not ask approval'); },
          confirm: async () => true, onCard: () => { throw new Error('closed service must not emit a card'); },
          onMessage: text => messages.push(text),
        });
        const result = await gate.submit({ text: ':screen Notepad: write 3', via: 'text' });
        ctx.recorder.event('closed-screen', { language, messages, state: result.state, calls });
        if (language === 'ko-KR') {
          const U1 = result.state === 'declined' && calls === 1 && messages.length === 1 && messages[0] === '이 컴퓨터에서 화면 조작이 꺼져 있습니다.';
          if (!U1) return simWorldFailure('U1 Korean closed-screen answer differs', JSON.stringify({ language, messages, state: result.state, calls }));
        }
        if (result.state !== 'declined' || calls !== 1 || messages.length !== 1 || messages[0] !== expected)
          return simWorldFailure('closed screen answer differs', JSON.stringify({ language, messages, state: result.state, calls }));
      }
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'ko-KR', platform: 'Win32' } });
      let prompt: ScreenStartPrompt | undefined;
      const gate = createChatScreenEntry({
        isDesktop: true, sessionId: 'card',
        acp: { send: async () => ({ ok: true, approvalId: 'one', planHash: 'hash', app: 'Excel', window: 'Book1', text: null, save: true, cells: { rows: [['이름'], ['3']], added: ['A2'], start: 'A1' } }) },
        providers: { screen: 'this computer', voice: 'on-device speech recognition' },
        consent: { granted: () => false, grant() {} },
        askStart: async value => { prompt = value; return false; }, confirm: async () => true,
        onCard: () => { throw new Error('declined approval must not create a card'); }, onMessage: () => {},
      });
      await gate.submit({ text: ':screen Excel: fill 3 rows', via: 'text' });
      if (!prompt) return simWorldFailure('start card missing', 'prepare did not create a prompt');
      const previousAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      try {
        let tree: ReturnType<typeof create> | undefined;
        await act(async () => { tree = create(createElement(ScreenStartCard, { prompt, running: false, onApprove() {}, onDecline() {}, onStop() {} })); });
        const text = JSON.stringify(tree!.toJSON());
        const expected = ['화면에서 실행: Excel', '열린 시트의 A1부터 2개 행을 채웁니다. 빈 셀만 채웁니다.', '한 번 승인', '대상 앱의 화면이 이 컴퓨터(으)로 전송됩니다.', '이름', '3'];
        const C1_START_CARD = expected.every(value => text.includes(value));
        if (!C1_START_CARD) return simWorldFailure('C1 Korean start card differs', text);
        ctx.recorder.event('start-card', { app: 'Excel', rows: 2, language: 'ko-KR' });
        await act(async () => { tree!.update(createElement(ScreenStartCard, { prompt: { ...prompt, cells: { rows: [['가']], added: [], start: 'B3', file: 'Report.xlsx' } }, running: false, onApprove() {}, onDecline() {}, onStop() {} })); });
        const fileText = JSON.stringify(tree!.toJSON());
        const E1 = text.includes('이름') && text.includes('3') && fileText.includes('Report.xlsx') && fileText.includes('B3') && fileText.includes('1개 행');
        if (!E1) return simWorldFailure('E1 names and numbers are not preserved in Korean cards', JSON.stringify({ text, fileText }));
        if (!fileText.includes('새 파일의 B3부터 1개 행을 채웁니다.') || !fileText.includes('Report.xlsx') || !fileText.includes('기존 파일은 덮어쓰지 않습니다.')) return simWorldFailure('Korean new file card differs', fileText);
        await act(async () => { tree!.update(createElement(ScreenStartCard, { prompt: null, running: true, onApprove() {}, onDecline() {}, onStop() {} })); });
        if (!JSON.stringify(tree!.toJSON()).includes('화면 작업을 실행 중입니다')) return simWorldFailure('Korean running card differs', JSON.stringify(tree!.toJSON()));
        await act(async () => { tree!.update(createElement(ScreenStartCard, { prompt: null, running: false, planning: true, onApprove() {}, onDecline() {}, onStop() {} })); });
        if (!JSON.stringify(tree!.toJSON()).includes('확인할 목록을 준비하고 있습니다')) return simWorldFailure('Korean planning card differs', JSON.stringify(tree!.toJSON()));
        await act(async () => tree!.unmount());
        const ref = { graph: 'chat', run: 'scene', node: 'screen' };
        const run = async (outcome: string, stopReason: string) => runOutputFirstCard({ app: 'Excel', say: 'fill cells' }, ref, {
          focus: { current: () => 'Book1' },
          provider: async () => ({ ok: true, outcome, evidence: { mode: 'dry-run', lines: ['click', 'type'], stopReason } }),
        });
        const success = await run('done', 'done');
        const failed = await run('failed', 'supervisor: time-limit');
        const stopped = stoppedCard(success);
        let C1_RESULT_CARD = true;
        for (const [card, expected] of [
          [success, ['Excel에서 2단계를 계획했습니다', '레시피로 저장', '과정 보기', '수정']],
          [failed, ['실패', '화면 작업이 제한 시간을 초과했습니다.', '작업을 더 작은 부분으로 나누어 요청하세요.']],
          [stopped, ['중단됨 — Esc를 두 번 눌렀습니다.', '작업이 끝나기 전에 중단했습니다.', '계속하려면 다시 요청하세요.']],
        ] as const) {
          await act(async () => { tree = create(createElement(OutputCardView, { card })); });
          const rendered = JSON.stringify(tree!.toJSON());
          C1_RESULT_CARD = C1_RESULT_CARD && expected.every(value => rendered.includes(value));
          if (!C1_RESULT_CARD) return simWorldFailure('C1 Korean result card differs', rendered);
          await act(async () => tree!.unmount());
        }
        const C1 = C1_START_CARD && C1_RESULT_CARD;
        if (!C1) return simWorldFailure('C1 Korean cards differ', 'start or result card assertion failed');
      } finally { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = previousAct; }
      return { ok: true };
    } finally {
      if (previous) Object.defineProperty(globalThis, 'navigator', previous);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  },
}];