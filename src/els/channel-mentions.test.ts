// ELS-LOOP-AGENT-CHAT — the channel line for loop agents: `@<id>` / `@loop:<id>` in a body (ws:supervisors) and the agent's
// own `ws:agent-<id>` channel call that agent's voice once per message, the answer threaded under it (replyTo); a timeout is
// «못 답함: <reason>»; acking a proposal card approves it (a visible «승인 P-…» line answered by the same voice).
// Expectations are independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChannelHub, loopTargets, mentionedLoops, type ChannelCaller, type ChannelMessage, type LoopVoiceAdapter, type LoopVoiceInput } from './channel-log.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'els-channel-mentions-'));
const op: ChannelCaller = { role: 'op', seat: 'OP' };
const person: ChannelCaller = { role: 'operator', human: true };
const hand = (pane: string, ws = 'supervisors'): ChannelCaller => ({ role: 'hand', pane, seat: `HAND-${pane}`, workspaces: [ws] });
const read = async (hub: ReturnType<typeof createChannelHub>, channel: string): Promise<ChannelMessage[]> =>
  (JSON.parse((await hub.apply({ action: 'read', channel, after: 0 }, op)).message) as { messages: ChannelMessage[] }).messages;
const voices = new Set(['run-supervisor', 'autopsy', 'guardian']);
const isVoice = (id: string): boolean => voices.has(id);

describe('mention grammar', () => {
  test('@loop:<id> always · bare @<id> only with a voice · not inside a word · trailing dot dropped', () => {
    expect(mentionedLoops('@run-supervisor 왜 실패했어?', isVoice)).toEqual(['run-supervisor']);
    expect(mentionedLoops('ping @OP and @autopsy.', isVoice)).toEqual(['autopsy']);
    expect(mentionedLoops('mail me at a@run-supervisor', isVoice)).toEqual([]);
    expect(mentionedLoops('(@loop:land-steward) 상태?', isVoice)).toEqual(['land-steward']);
    expect(mentionedLoops('@guardian @guardian 둘 다', isVoice)).toEqual(['guardian']);
  });
  test('targets: body mentions · ws:agent-<id> · bare `to` with a voice; a loop sender wakes nobody by mention', () => {
    const from = { role: 'hand' as const, pane: 'p1' };
    expect(loopTargets({ channel: 'ws:supervisors', from, type: 'say', body: '@run-supervisor @OP 지금 뭐 해?' }, isVoice)).toEqual(['run-supervisor']);
    expect(loopTargets({ channel: 'ws:agent-autopsy', from, type: 'say', body: '오늘 몇 건?' }, isVoice)).toEqual(['autopsy']);
    expect(loopTargets({ channel: 'ws:supervisors', from, type: 'say', to: ['guardian', 'p2'], body: 'x' }, isVoice)).toEqual(['guardian']);
    expect(loopTargets({ channel: 'ws:supervisors', from: { role: 'loop', seat: 'loop:autopsy' }, type: 'say', body: '@run-supervisor 봐 줘' }, isVoice)).toEqual([]);
  });
});

describe('the bridge', () => {
  test('a mention in ws:supervisors → one threaded answer; mention ⊕ to on the same loop → still one call; @OP → none', async () => {
    const dir = tmp();
    try {
      const calls: LoopVoiceInput[] = [];
      const voice: LoopVoiceAdapter = async (i) => { calls.push(i); return { text: `${i.loop}: 오늘 교정 3건`, evidence: ['journal:run-supervisor'] }; };
      const hub = createChannelHub({ dir, loopVoice: (l) => (voices.has(l) ? voice : undefined) });
      const a = JSON.parse((await hub.apply({ action: 'post', channel: 'ws:supervisors', body: '@run-supervisor 오늘 뭐 했어?', to: ['loop:run-supervisor'] }, hand('p1'))).message) as { id: string };
      await hub.idle();
      const b = JSON.parse((await hub.apply({ action: 'post', channel: 'ws:supervisors', body: '@OP 이건 사람한테' }, hand('p1'))).message) as { id: string };
      await hub.idle();
      expect(calls.map(c => [c.loop, c.messageId, c.text])).toEqual([['run-supervisor', a.id, '@run-supervisor 오늘 뭐 했어?']]);
      const msgs = await read(hub, 'ws:supervisors');
      expect(msgs.map(m => [m.type, m.from.pane ?? m.from.seat, m.replyTo ?? null, m.body])).toEqual([
        ['say', 'p1', null, '@run-supervisor 오늘 뭐 했어?'],
        ['answer', 'loop:run-supervisor', a.id, 'run-supervisor: 오늘 교정 3건'],
        ['say', 'p1', null, '@OP 이건 사람한테'],
      ]);
      expect(b.id).toBe(msgs[2]!.id);
      hub.dispose();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('ws:agent-<id> talks to that agent without a mention; a timeout answers «못 답함: timed out» under the message', async () => {
    const dir = tmp();
    try {
      const timers: Array<() => void> = [];
      const slow: LoopVoiceAdapter = () => new Promise(() => {});
      const hub = createChannelHub({ dir, setTimer: (cb) => { timers.push(cb); return timers.length; }, clearTimer: () => {}, loopVoice: (l) => (l === 'autopsy' ? slow : undefined) });
      const m = JSON.parse((await hub.apply({ action: 'post', channel: 'ws:agent-autopsy', body: '부검 몇 건?' }, person)).message) as { id: string };
      await new Promise((r) => setTimeout(r, 5));
      timers[timers.length - 1]!(); // the voice deadline fires
      await hub.idle();
      const msgs = await read(hub, 'ws:agent-autopsy');
      expect(msgs[1]).toMatchObject({ type: 'system', replyTo: m.id, body: 'loop:autopsy 못 답함: timed out' });
      hub.dispose();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('ack on a proposal card → «승인 P-…» line from the acker (threaded) → the same voice answers it; a plain ack does nothing more', async () => {
    const dir = tmp();
    try {
      const calls: LoopVoiceInput[] = [];
      const voice: LoopVoiceAdapter = async (i) => {
        calls.push(i);
        return i.text.startsWith('승인') ? { text: 'P-0a1b2c 적용', evidence: ['proposal:P-0a1b2c'] } : { text: '📝 제안 P-0a1b2c — 정책 변경', evidence: ['proposal:P-0a1b2c', 'diff:abc'] };
      };
      const hub = createChannelHub({ dir, loopVoice: (l) => (l === 'run-supervisor' ? voice : undefined) });
      await hub.apply({ action: 'post', channel: 'ws:supervisors', body: '@run-supervisor 정책: stale_record_min 90 → 60' }, person);
      await hub.idle();
      const cardMsg = (await read(hub, 'ws:supervisors'))[1]!;
      expect(cardMsg.refs).toEqual(['proposal:P-0a1b2c', 'diff:abc']);
      const acked = JSON.parse((await hub.apply({ action: 'ack', channel: 'ws:supervisors', id: cardMsg.id }, op)).message) as { approval?: string };
      await hub.idle();
      // the same ack twice is one approval
      await hub.apply({ action: 'ack', channel: 'ws:supervisors', id: cardMsg.id }, op);
      await hub.idle();
      const msgs = await read(hub, 'ws:supervisors');
      expect(msgs.slice(2).map(m => [m.type, m.from.seat ?? m.from.role, m.replyTo === cardMsg.id || m.replyTo === acked.approval, m.body])).toEqual([
        ['say', 'OP', true, '승인 P-0a1b2c (ack)'],
        ['answer', 'loop:run-supervisor', true, 'P-0a1b2c 적용'],
      ]);
      expect(calls.map(c => c.text)).toEqual(['@run-supervisor 정책: stale_record_min 90 → 60', '승인 P-0a1b2c (ack)']);
      // an ordinary message ack never approves anything
      const plain = (await read(hub, 'ws:supervisors'))[0]!;
      expect(JSON.parse((await hub.apply({ action: 'ack', channel: 'ws:supervisors', id: plain.id }, op)).message)).toEqual({ id: plain.id, by: 'seat:OP' });
      hub.dispose();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
