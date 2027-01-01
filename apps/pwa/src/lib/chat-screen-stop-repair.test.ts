import { describe, expect, test } from 'bun:test';
import { createChatScreenEntry } from './chat-screen-entry';
import { createScreenChatGate, type ScreenChatCard, type ScreenChatEvent } from './chat-screen-gate';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const prep = { ok: true, approvalId: 'approval', planHash: 'hash', app: 'Notes' };
const input = { text: ':screen Notes: write hello', via: 'text' as const };
const irreversible = { text: ':screen Notes: delete old note', via: 'text' as const };
const bounded = <T>(p: Promise<T>) => Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 40))]);

describe('desktop screen stop repair', () => {
  test('leaving and remounting cannot revive an outstanding approval', async () => {
    const approval = deferred<boolean>();
    const actions: string[] = [];
    const entry = createChatScreenEntry({
      isDesktop: true, sessionId: 'test-session', providers: { screen: 'test', voice: 'test' },
      consent: { granted: () => false, grant: () => {} },
      acp: { send: async (_method, params) => { actions.push(String(params.action)); return prep; } },
      askStart: () => approval.promise, confirm: async () => true, onCard: () => {}, onMessage: () => {},
    });
    const result = entry.submit(input);
    await Promise.resolve(); await Promise.resolve();
    entry.leave();
    entry.leave(false);
    approval.resolve(true);
    expect(await bounded(result)).toMatchObject({ state: 'declined', runs: 0 });
    expect(actions).toEqual(['prepare']);
  });
  for (const phase of ['prepare', 'start approval'] as const) test(`Esc twice during ${phase} stops the shipped entry`, async () => {
    const waitPrepare = deferred<typeof prep>();
    const waitApproval = deferred<boolean>();
    const cards: ScreenChatCard[] = [];
    const actions: string[] = [];
    let approvalSeen = false;
    const entry = createChatScreenEntry({
      isDesktop: true, sessionId: 'test-session', providers: { screen: 'test', voice: 'test' },
      consent: { granted: () => false, grant: () => {} },
      acp: { send: async (_method, params) => { actions.push(String(params.action)); if (params.action === 'prepare') return phase === 'prepare' ? waitPrepare.promise : prep; if (params.action === 'stop') return { ok: true }; throw new Error('unexpected run'); } },
      askStart: async () => { approvalSeen = true; return waitApproval.promise; }, confirm: async () => true,
      onCard: (card) => cards.push(card), onMessage: () => {},
    });
    const result = entry.submit(input);
    if (phase === 'start approval') { await Promise.resolve(); await Promise.resolve(); expect(approvalSeen).toBe(true); }
    expect(entry.running()).toBe(true);
    expect(entry.escape()).toBe('armed');
    expect(entry.escape()).toBe('stopping');
    const stopped = await bounded(result);
    expect(stopped).toMatchObject({ state: 'stopped' });
    expect(cards).toHaveLength(1);
    expect(cards[0]?.stopped).toBe(true);
    waitPrepare.resolve(prep); waitApproval.resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(actions).toEqual(['prepare', 'stop']);
    expect(cards).toHaveLength(1);
  });

  for (const phase of ['consent', 'confirmation'] as const) test(`Esc twice releases the gate during ${phase} without answering`, async () => {
    const wait = deferred<boolean>();
    const events: ScreenChatEvent[] = [];
    let runs = 0;
    const gate = createScreenChatGate({
      providers: { screen: 'test', voice: 'test' },
      consent: { granted: () => phase !== 'consent', grant: () => {} },
      ask: () => wait.promise, confirm: () => wait.promise,
      emit: (event) => events.push(event),
      run: async () => { runs++; throw new Error('unexpected run'); },
    });
    const result = gate.submit(phase === 'consent' ? input : irreversible);
    expect(gate.escape()).toBe('armed');
    expect(gate.escape()).toBe('stopping');
    expect(await bounded(result)).toMatchObject({ state: 'stopped' });
    expect(gate.running()).toBe(false);
    expect(events.filter((event) => event.type === 'card')).toHaveLength(1);
    const next = gate.submit(phase === 'consent' ? input : irreversible);
    expect(gate.running()).toBe(true);
    expect(gate.escape()).toBe('armed'); expect(gate.escape()).toBe('stopping');
    expect(await bounded(next)).toMatchObject({ state: 'stopped' });
    wait.resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toBe(0);
    expect(events.filter((event) => event.type === 'card')).toHaveLength(2);
  });
});

test('two-computer card interrupted before yes never sends a run, including a late yes', async () => {
  const approval = deferred<boolean>();
  const actions: string[] = [];
  const entry = createChatScreenEntry({
    isDesktop: true, sessionId: 'test-session', providers: { screen: 'test', voice: 'test' },
    consent: { granted: () => true, grant: () => {} },
    acp: { send: async (_method, params) => {
      actions.push(String(params.action));
      return params.action === 'stop' ? { ok: true } : { ...prep, parts: [
        { computer: 'windows', words: '윈도우에서 엑셀 정리하고', usesResultOf: null },
        { computer: 'mac', words: '맥 키노트에 넣어줘', usesResultOf: 0 },
      ] };
    } },
    askStart: () => approval.promise, confirm: async () => true, onCard: () => {}, onMessage: () => {},
  });
  const result = entry.submit({ text: '윈도우에서 엑셀 정리하고 맥 키노트에 넣어줘', via: 'text' });
  await Promise.resolve(); await Promise.resolve();
  expect(entry.escape()).toBe('armed');
  expect(entry.escape()).toBe('stopping');
  expect(await bounded(result)).toMatchObject({ state: 'stopped' });
  approval.resolve(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(actions).toEqual(['prepare', 'stop']);
});
