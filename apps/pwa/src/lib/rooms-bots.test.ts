import { expect, test } from 'bun:test';
import { botsNamed, mentionCandidates, mentionQuery, roomsApi, type RoomMessageView } from './rooms-client';
import { firstWords, nextBot, openAnswer, roomWorks, talkLines } from './rooms-view';

const bots = [{ address: 'bot:dana', label: '다나' }, { address: 'bot:writer', label: '글쓰는 하루' }, { address: 'bot:dana2', label: '다나이' }];

test('names typed by hand, with a Korean ending, in the order of the line', () => {
  expect(botsNamed('@글쓰는하루가 쓰고 @다나야 봐 줘', bots)).toEqual(['bot:writer', 'bot:dana']);
  expect(botsNamed('@다나이 먼저', bots)).toEqual(['bot:dana2']);
  expect(botsNamed('mail me at a@다나 or @bot:writer', bots)).toEqual(['bot:writer']);
  expect(botsNamed('@danaide', bots)).toEqual([]);
  expect(mentionQuery('안녕 @다', 5)).toEqual({ start: 3, query: '다' });
});

test('own bots come from the one bot list: the name, what it does, and a turned-off one is not offered', async () => {
  const list = await roomsApi.bots({ fetchJson: async <T,>() => ({ personas: [
    { personaId: 'dana', displayName: '다나 · 코치', description: '매주 점검', bot: { callableBy: 'me' } }, { personaId: 'sage', displayName: 'Sage' }, { personaId: 'off', displayName: 'Off', bot: { enabled: false } }] }) as T });
  expect(list).toEqual([{ address: 'bot:dana', label: '다나', runtime: 'persona', bot: true, about: '코치 · 매주 점검' }, { address: 'bot:off', label: 'Off', runtime: 'persona', bot: true, off: true }]);
  expect(mentionCandidates('', { agents: [], members: [] }, { agents: list, families: [] }, undefined, true).map((c) => c.address)).toEqual(['bot:dana']);
});

const line = (id: string, over: Partial<RoomMessageView>): RoomMessageView => ({ id, seq: Number(id.slice(1)), at: 1, kind: 'say', from: 'human:owner', fromKind: 'human', body: id, ...over });
const answer = (id: string, from: string, to: string, body = id): RoomMessageView => line(id, { kind: 'answer', from, fromKind: 'agent', replyTo: to, thread: to, body });

test('two bots in one line make one card; the last answer stands open, the others are folded', () => {
  const messages = [line('m1', { to: ['bot:a', 'bot:b'] }), answer('m2', 'bot:a', 'm1')];
  const half = roomWorks(messages, [{ trigger: 'm1', agent: 'bot:a', state: 'done' }, { trigger: 'm1', agent: 'bot:b', state: 'working', text: 'so' }]);
  expect(half.get('m1')!.parts.map((p) => p.state)).toEqual(['done', 'working']);
  expect(openAnswer(half.get('m1')!)).toBeUndefined();
  expect(talkLines(messages, half).map((m) => m.id)).toEqual(['m1']);
  // Stop: the half answer is there, the line that says so is not yet.
  const stopping = roomWorks(messages, [{ trigger: 'm1', agent: 'bot:a', state: 'stopped' }, { trigger: 'm1', agent: 'bot:b', state: 'stopped' }]);
  expect(stopping.get('m1')!.parts.map((p) => p.state)).toEqual(['stopped', 'stopped']);
  const done = [...messages, answer('m3', 'bot:b', 'm1'), line('m4', { thread: 'm1' }), line('m5', { to: ['bot:a'] }), answer('m6', 'bot:a', 'm5')];
  expect(talkLines(done, roomWorks(done, [])).map((m) => m.id)).toEqual(['m1', 'm3', 'm5', 'm6']);
  expect(nextBot(done, ['bot:a', 'bot:b'])).toBe('bot:a');
  expect(nextBot([], ['bot:b'])).toBe('bot:b');
});

test('a debate card keeps every completed turn and opens the final decision', () => {
  const messages = [line('m1', { body: '@bot:a @bot:b 토론해 줘', to: ['bot:a', 'bot:b'] }),
    answer('m2', 'bot:a', 'm1', 'First'), answer('m3', 'bot:b', 'm1', 'Second'),
    answer('m4', 'bot:a', 'm1', 'Third'), answer('m5', 'bot:b', 'm1', 'Decision unless cost changes')];
  const work = roomWorks(messages, []).get('m1')!;
  expect(work.parts.map(p => p.answer?.body)).toEqual(['First', 'Second', 'Third', 'Decision unless cost changes']);
  expect(openAnswer(work)?.body).toBe('Decision unless cost changes');
  const stopped = roomWorks(messages.slice(0, 4), []).get('m1')!;
  expect(stopped.parts.map(p => p.answer?.body)).toEqual(['First', 'Second', 'Third']);
});

test('the first words of an answer keep its numbers and leave out tables and drawn blocks', () => {
  expect(firstWords('2주 뒤 전시를 기준으로 했어요.')).toBe('2주 뒤 전시를 기준으로 했어요.');
  expect(firstWords('```csv\na,b\n```\n| 할 일 | 언제 |\n\n1. **먼저** 고르기')).toBe('먼저 고르기');
});
