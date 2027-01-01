// The real chat entry talks to a fake daemon; approval is controlled by the person in this scene.
import { createChatScreenEntry, type ScreenStartPrompt } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SKYDIVE-CARD-IN-PLAIN-KOREAN',
  title: 'A plain Notepad request waits for one approval',
  async run(ctx) {
    const calls: Record<string, unknown>[] = [];
    const sent = () => calls.length;
    const cards: ScreenStartPrompt[] = [];
    let approve!: (value: boolean) => void;
    const entry = createChatScreenEntry({
      acp: { send: async (_method, params) => {
        calls.push(params);
        if (params.action === 'prepare') return { ok: true, approvalId: 'approval', planHash: 'plan', app: 'Notepad', window: 'Untitled - Notepad', text: params.say === 'type "hello"' ? 'hello' : '안녕하세요', save: false };
        return { ok: true, card: { kind: 'output-card', status: 'done', title: '', app: 'Notepad', result: '', ref: { graph: '', run: '', node: '' }, buttons: [], irreversible: [], evidence: { mode: '', steps: 0, frameHashes: [], stopReason: '', startedAt: null, endedAt: null }, replay: { label: '', href: '' }, focus: { before: '', after: '', changed: false } } };
      } },
      sessionId: 'test', isDesktop: true,
      consent: { granted: () => false, grant: () => {} }, providers: { screen: 'screen provider', voice: 'voice provider' },
      askStart: p => { cards.push(p); return new Promise(resolve => { approve = resolve; }); },
      confirm: async () => true, onCard: () => {}, onMessage: () => {},
    });
    for (const text of ['메모장에 써 줘', '메모장에 "안녕" 써 줄래?', '메모장에 "한\n줄" 써 줘']) {
      if ((await entry.submit({ text, via: 'text' })).state !== 'ignored' || sent()) return simWorldFailure('ambiguous input should stay in chat', text);
    }
    const pending = entry.submit({ text: '메모장에 "안녕하세요" 라고 써 줘', via: 'text' });
    await Promise.resolve(); await Promise.resolve();
    const prompt = cards[0];
    if (!prompt || prompt.text !== '안녕하세요' || prompt.app !== 'Notepad' || prompt.save || sent() !== 1 || calls[0]?.action !== 'prepare' || calls[0]?.say !== 'type "안녕하세요"') return simWorldFailure('expected card before any run', JSON.stringify({ prompt, calls }));
    approve(true);
    const result = await pending;
    if (result.state !== 'card' || sent() !== 2 || calls[1]?.action !== 'run' || calls[1]?.say !== 'type "안녕하세요"') return simWorldFailure('expected one approved run', JSON.stringify({ result, calls }));
    const english = entry.submit({ text: 'Type "hello" in Notepad', via: 'text' });
    await Promise.resolve(); await Promise.resolve();
    if (calls[2]?.action !== 'prepare' || calls[2]?.say !== 'type "hello"' || cards[1]?.text !== 'hello') return simWorldFailure('English request must prepare the same card', JSON.stringify(calls));
    approve(false);
    if ((await english).state !== 'declined' || sent() !== 3) return simWorldFailure('English decline must not run', JSON.stringify(calls));
    ctx.recorder.event('approved-once', { beforeApproval: 'prepare only', language: 'ko-KR', english: 'checked' });
    return { ok: true };
  },
}];
