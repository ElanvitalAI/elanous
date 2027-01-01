import { describe, expect, test } from 'bun:test';
import { askAddressee, createVoiceTranscriptHandler, createAddresseeGate } from './addressee.js';
import { runVoiceAddresseeProof } from '../ux-sim/sim-world/desktop/voice-addressee-gate.js';

test('other-speaker short answer is retained without a confirmation question', () => {
  const contexts: string[] = [], notifications: string[] = [], commands: string[] = [];
  const handle = createVoiceTranscriptHandler({
    context: text => contexts.push(text), notify: text => notifications.push(text), submit: text => commands.push(text),
  });
  handle({ kind: 'final', text: '응 좋아' });
  expect(contexts).toEqual(['응 좋아']);
  expect(notifications).toEqual([]);
  expect(commands).toEqual([]);
  handle({ kind: 'final', text: '엘라누스, 주변 대화 보여줘' });
  expect(notifications).toEqual(['응 좋아']);
});

test('punctuated other-speaker short answer remains nearby context', () => {
  const contexts: string[] = [], notifications: string[] = [];
  const handle = createVoiceTranscriptHandler({
    context: text => contexts.push(text), notify: text => notifications.push(text), submit() {},
  });
  handle({ kind: 'final', text: '응 좋아!' });
  expect(contexts).toEqual(['응 좋아!']);
  expect(notifications).toEqual([]);
});

test('addressed light control and possession remain distinct', () => {
  const events: string[] = [];
  const handle = createVoiceTranscriptHandler({
    submit: text => events.push(`command:${text}`),
    notify: text => events.push(text),
    context: text => events.push(`context:${text}`),
  });
  for (const text of ['엘라누스, 불 꺼', '엘라누스, 이거 내 꺼', '엘라누스, 이거 네 꺼', '오늘 날씨가 좋아']) {
    handle({ kind: 'final', text });
  }
  expect(events).toEqual(['command:불 꺼', askAddressee, askAddressee, 'context:오늘 날씨가 좋아']);
});

test('successive final transcripts keep commands, context, and clarification separate', () => {
  const commands: string[] = [];
  const contexts: string[] = [];
  const questions: string[] = [];
  const handle = createVoiceTranscriptHandler({
    submit: text => commands.push(text),
    notify: text => questions.push(text),
    context: text => contexts.push(text),
  });
  handle({ kind: 'partial', text: '엘라누스, 불 꺼' });
  handle({ kind: 'final', text: '엘라누스, 불 꺼' });
  handle({ kind: 'final', text: '오늘 날씨가 좋아' });
  handle({ kind: 'final', text: '엘라누스, 이거 내 꺼' });
  expect(commands).toEqual(['불 꺼']);
  expect(contexts).toEqual(['오늘 날씨가 좋아']);
  expect(questions).toEqual([askAddressee]);
});

test('both voice addressee proof routes count the added ambient statements', async () => {
  const ctx = { recorder: { event() {} } } as unknown as Parameters<typeof runVoiceAddresseeProof>[0];
  expect(await runVoiceAddresseeProof(ctx, true)).toEqual({ ok: true });
  expect(await runVoiceAddresseeProof(ctx)).toEqual({ ok: true });
});

test('popup operations stay commands while ambient text remains context', () => {
  const gate = createAddresseeGate('popup');
  expect(gate.decide('새 셸 열어')).toEqual({ kind: 'command', text: '새 셸 열어' });
  expect(gate.decide('오늘 날씨가 좋아')).toEqual({ kind: 'context', text: '오늘 날씨가 좋아' });
  expect(gate.decide('이거 좀')).toEqual({ kind: 'unknown' });
  expect(gate.decide('엘라누스, 주변 대화 보여줘')).toEqual({ kind: 'recall', text: '오늘 날씨가 좋아' });
  gate.clear();
  expect(gate.decide('엘라누스, 주변 대화 보여줘')).toEqual({ kind: 'recall', text: '주변 대화 없음' });
});

test('ambient context is isolated between gates and cleared independently', () => {
  const first = createAddresseeGate('mic');
  const second = createAddresseeGate('popup');
  first.decide('오늘 날씨가 좋아');
  second.decide('밖에 비가 와요');
  first.decide('회의는 내일이야');
  expect(first.decide('엘라누스, 주변 대화 보여줘')).toEqual({ kind: 'recall', text: '오늘 날씨가 좋아 · 회의는 내일이야' });
  expect(second.decide('엘라누스, 주변 대화 보여줘')).toEqual({ kind: 'recall', text: '밖에 비가 와요' });
  first.clear();
  expect(first.decide('엘라누스, 주변 대화 보여줘')).toEqual({ kind: 'recall', text: '주변 대화 없음' });
  expect(second.decide('엘라누스, 주변 대화 보여줘')).toEqual({ kind: 'recall', text: '밖에 비가 와요' });
});

test('merged gate preserves light control, ownership, and ambient context across a session', () => {
  const gate = createAddresseeGate('mic');
  expect(gate.decide('오늘 날씨가 좋아')).toEqual({ kind: 'context', text: '오늘 날씨가 좋아' });
  expect(gate.decide('엘라누스, 불 꺼')).toEqual({ kind: 'command', text: '불 꺼' });
  expect(gate.decide('엘라누스, 이거 내 꺼')).toEqual({ kind: 'unknown' });
  expect(gate.decide('엘라누스, 주변 대화 보여줘')).toEqual({ kind: 'recall', text: '오늘 날씨가 좋아' });
});

describe('ambient declarative speech', () => {
  test('unaddressed statements are context, not commands or questions', () => {
    const events: string[] = [];
    const handle = createVoiceTranscriptHandler({
      submit: text => events.push(`command:${text}`),
      notify: text => events.push(`question:${text}`),
      context: text => events.push(`context:${text}`),
    });
    for (const text of ['오늘 날씨가 좋아', '밖에 비가 와요', '회의는 내일이야', '점심은 맛있었어']) {
      handle({ kind: 'final', text });
    }
    expect(events).toEqual([
      'context:오늘 날씨가 좋아', 'context:밖에 비가 와요',
      'context:회의는 내일이야', 'context:점심은 맛있었어',
    ]);
  });

  test('an unaddressed request and incomplete phrase still ask exactly once', () => {
    const events: string[] = [];
    const handle = createVoiceTranscriptHandler({
      submit: text => events.push(`command:${text}`),
      notify: text => events.push(text),
      context: text => events.push(`context:${text}`),
    });
    for (const text of ['불 꺼', '이거 좀', '이리 와요']) handle({ kind: 'final', text });
    expect(events).toEqual([askAddressee, askAddressee, askAddressee]);
  });

  test('응 좋아 is nearby conversation through the real voice handler, while short answers still ask', () => {
    const contexts: string[] = [];
    const questions: string[] = [];
    const handle = createVoiceTranscriptHandler({
      submit() {},
      notify: text => questions.push(text),
      context: text => contexts.push(text),
    });
    handle({ kind: 'final', text: '응 좋아' });
    expect(contexts).toEqual(['응 좋아']);
    expect(questions).toEqual([]);

    const gate = createAddresseeGate('mic');
    expect(gate.decide('오늘 날씨 좋아')).toEqual({ kind: 'context', text: '오늘 날씨 좋아' });
    for (const text of ['좋아', '아니야', '응, 정말 좋아!', '먹었어']) expect([text, gate.decide(text)]).toEqual([text, { kind: 'unknown' }]);
    // what somebody says to another person on the phone stays as it was
    expect(gate.decide('응, 나중에 전화할게').kind).toBe('context');
  });
});
