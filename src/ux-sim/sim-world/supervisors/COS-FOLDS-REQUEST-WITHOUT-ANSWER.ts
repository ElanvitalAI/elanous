import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

// 12-22: 28 questions of hands that were written into an older thread were classed «status-reply», folded into a news card and closed.
// The hands kept waiting. The real card, body and mail store run here; only the clock and the heavy steward tick are replaced.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COS-FOLDS-REQUEST-WITHOUT-ANSWER',
  title: 'A hand question reaches its owner as its own mail and stays open until the hand is answered; news still folds',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'cos-ask'), storePath = join(root, 'messages.db');
    mkdirSync(root, { recursive: true });
    let now = new Date('2026-12-22T09:00:00Z');
    const mail = <T>(use: (store: MsgStore) => T): T => {
      const store = new MsgStore(storePath, { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
      try { return use(store); } finally { store.close(); }
    };
    const post = (m: MessageEnvelope): number => mail(store => store.post(m, { dedupe: false }).id);
    const box = (to: string) => mail(store => store.list(to, 0, 100));
    const card = loadCard('steward-mail'), env = { stateRoot: root, card };
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'HAND-06', 'HAND-07', 'HAND-20'] }] });
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), beat: () => undefined, post: () => 1 };
    const live = liveMailQueueDeps(env, { storePath, ladder });
    const tick = async () => {
      now = new Date(now.getTime() + 10 * 60_000);
      const body = createMailQueueBody(env, { ...live, stewardTick: async () => null, jev: async () => null, recommend: async () => null, pointer: () => null,
        crownItems: () => [], routing: () => null, unanswered: () => [], calibration: () => null, clock: () => now.getTime() });
      return supervisorTick(card, body, ports, now);
    };
    const thread = post({ from: 'OP', to: 'HAND-06', body: 'Cell A is on hold.', kind: 'decision', intent: 'decision' });
    const ask = post({ from: 'HAND-06', to: 'OP', body: 'Does the hold on cell A cover cell B too?', kind: 'question', intent: 'request', replyTo: thread, refs: ['cell:B'] });
    const second = post({ from: 'HAND-20', to: 'OP', body: `Please review PR ${ctx.seed}.`, kind: 'request', intent: 'request', refs: ['pr:20'] });
    const news = post({ from: 'HAND-07', to: 'OP', body: 'Tests passed.', kind: 'report', intent: 'info' });
    // asked of COS itself · the same words twice · and the first notice to the asking hand cannot be written
    const direct = post({ from: 'HAND-07', to: 'COS', body: 'Who owns cell D?', kind: 'question', intent: 'request' });
    now = new Date(now.getTime() + 1_000);
    const twice = post({ from: 'HAND-20', to: 'OP', body: `Please review PR ${ctx.seed}.`, kind: 'request', intent: 'request', refs: ['pr:20'] });
    let refuse = 1;
    const livePost = live.post;
    live.post = m => (m.refs.includes('steward-mail:ask-told') && refuse-- > 0 ? null : livePost(m));
    await tick(); await tick();
    const asks = box('OP').filter(m => m.refs?.includes('steward-mail:ask'));
    const told = box('HAND-06').filter(m => m.refs?.includes('steward-mail:ask-told') && m.refs.includes(`msg:${ask}`));
    const seen = (id: number): boolean => !box('OP').some(m => m.id === id);
    if (asks.length !== 3 || !asks.some(m => m.refs?.includes(`msg:${direct}`)) || asks.some(m => m.refs?.includes(`msg:${twice}`)) || !asks.some(m => m.refs?.includes(`msg:${ask}`) && m.deadlineAt && m.body.includes('cell B')) || !asks.some(m => m.refs?.includes(`msg:${second}`)))
      return { ok: false, reason: 'one-mail-per-question', diff: JSON.stringify(asks.map(m => [m.refs, m.body])) };
    if (told.length !== 1 || !told[0]!.body.includes('OP')) return { ok: false, reason: 'sender-not-told', diff: JSON.stringify(told.map(m => m.body)) };
    if (seen(ask) || seen(second) || seen(twice) || !seen(news)) return { ok: false, reason: 'closed-before-answer', diff: JSON.stringify({ ask: seen(ask), second: seen(second), news: seen(news) }) };
    const reminder = post({ from: 'HAND-06', to: 'OP', body: 'Still waiting.', kind: 'reminder', intent: 'request', refs: [`wait-retry-of:${ask}`] });
    await tick();
    if (box('OP').filter(m => m.refs?.includes('steward-mail:ask')).length !== 3) return { ok: false, reason: 'reminder-made-a-second-mail', diff: '' };
    const owned = asks.find(m => m.refs?.includes(`msg:${ask}`))!.id;
    if (box('OP').filter(m => m.refs?.includes(`wait-retry-of:${owned}`)).length !== 1) return { ok: false, reason: 'owner-does-not-see-the-reminder', diff: String(owned) };
    // a status line of the owner and a third seat's reply are not the answer
    post({ from: 'OP', to: 'HAND-06', body: 'Looking.', kind: 'info', intent: 'info', replyTo: ask });
    post({ from: 'HAND-20', to: 'HAND-06', body: 'I wonder too.', kind: 'reply', intent: 'info', replyTo: ask });
    await tick();
    if (seen(ask) || seen(reminder)) return { ok: false, reason: 'a-note-closed-the-question', diff: '' };
    now = new Date(now.getTime() + 60_000);
    post({ from: 'OP', to: 'HAND-06', body: 'No, only cell A.', kind: 'answer', intent: 'info', replyTo: ask });
    await tick();
    const end = { ask: seen(ask), reminder: seen(reminder), second: seen(second) };
    ctx.recorder.event('cos.ask', { asks: asks.length, ...end });
    return end.ask && end.reminder && !end.second ? { ok: true } : { ok: false, reason: 'answer-closes-only-its-question', diff: JSON.stringify(end) };
  },
}];
