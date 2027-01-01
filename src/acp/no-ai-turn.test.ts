import { expect, test } from 'bun:test';
import menu from '../../graphs/policies/desktop-app-menu.yaml';
import { NoLlmProviderAvailableError } from '../llm.js';
import { withNoAiNotice } from './no-ai-turn.js';

const turn = (userText: string, aborted = false) => { const said: string[] = []; return { sessionId: 's', userText, isAborted: () => aborted, push: async (c: string) => { said.push(c); }, said }; };
const boom = async () => { throw new NoLlmProviderAvailableError(); };

test('CHAT-NO-AI-NOTICE: no AI connected → one plain sentence with where to connect, in the person\'s language', async () => {
  const ko = turn('안녕'), en = turn('hello');
  const run = withNoAiNotice(boom, { usable: () => false, machineLocale: () => 'en-US' });
  await run(ko);
  expect(ko.said).toHaveLength(1);
  expect(ko.said[0]).toContain('연결된 AI 가 없습니다');
  // A browser has no File menu: the sentence itself leads there.
  expect(ko.said[0]).toContain('[AI 연결하기](/app/setup/)');
  expect(ko.said[0]).toContain('Connect AI Subscription');
  const lang = process.env.LANG;
  try { delete process.env.LANG; await run(en); } finally { if (lang !== undefined) process.env.LANG = lang; }
  expect(en.said[0]).toContain('No AI is connected yet');
  expect(en.said[0]).toContain('[Connect an AI](/app/setup/)');
});

test('an AI is connected, the judgment itself fails, or the person stopped the turn → the real error stays', async () => {
  for (const [usable, t] of [[() => true, turn('a')], [() => { throw new Error('x'); }, turn('a')], [() => false, turn('a', true)]] as const) {
    await expect(withNoAiNotice(boom, { usable })(t)).rejects.toThrow('No LLM provider available');
    expect(t.said).toEqual([]);
  }
});

test('a turn that works is untouched', async () => {
  const t = turn('a');
  await withNoAiNotice(async (x: typeof t) => { await x.push('hi'); }, { usable: () => false })(t);
  expect(t.said).toEqual(['hi']);
});

test('no AI connected, but the turn failed for another reason (a full disk) → the disk error is what the person sees', async () => {
  const t = turn('안녕');
  const disk = withNoAiNotice(async () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); }, { usable: () => false });
  await expect(disk(t)).rejects.toThrow('ENOSPC');
  expect(t.said).toEqual([]);
});

test('the menu named in the sentence is the one the app shows (graphs/policies/desktop-app-menu.yaml · its Korean words in the Korean sentence)', async () => {
  const file = (menu as unknown as { menus: { id: string; label?: string; items?: { action?: string; label?: string; label_ko?: string }[] }[] }).menus.find((m) => m.id === 'file')!;
  const item = file.items!.find((i) => i.action === 'first-run.connect-subscription')!;
  const ko = (menu as unknown as { ko: Record<string, string> }).ko;
  for (const said of ['안녕', 'hello']) {
    const t = turn(said);
    await withNoAiNotice(boom, { usable: () => false, machineLocale: () => 'en-US' })(t);
    expect(t.said[0]).toContain(`${file.label} › ${item.label}`);
    if (said === '안녕') expect(t.said[0]).toContain(`${ko[file.label!]} › ${ko[item.label!]}`);
  }
});

test('an explicitly selected disconnected AI is named without leaking untrusted provider names', async () => {
  const named = turn('hello');
  await withNoAiNotice(boom, { route: () => ({ usable: false, provider: 'acp:claude', via: 'none', why: 'unavailable' }), machineLocale: () => 'en-US' })(named);
  expect(named.said[0]).toContain('Claude needs to be connected or signed in.');
  expect(named.said[0]).toContain('Connect AI Subscription');
  const unknown = turn('hello');
  await withNoAiNotice(boom, { route: () => ({ usable: false, provider: 'untrusted-secret', via: 'none', why: 'unavailable' }), machineLocale: () => 'en-US' })(unknown);
  expect(unknown.said[0]).not.toContain('untrusted-secret');
});
