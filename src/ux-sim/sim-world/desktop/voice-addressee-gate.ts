import { createVoiceTranscriptHandler } from '../../../voice/addressee.js';
import { createVoiceMode } from '../../../voice/voice-mode.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

// Contract U1. Each row has a separate oracle. Only STT and capture are synthetic.
const commands = [
  ['엘라누스, 새 셸 열어주시면 감사하겠습니다', '새 셸 열어주시면 감사하겠습니다'],
  ['엘라누스야 일정 보여줘', '일정 보여줘'],
  ['엘라누스 탭 추가해 줘', '탭 추가해 줘'],
  ['엘라누스, 회의록 요약해줘', '회의록 요약해줘'],
  ['Elanous, open a tab', 'open a tab'],
  ['엘라누스야, 검색해 주세요', '검색해 주세요'],
  ['엘라누스 창 닫아', '창 닫아'],
  ['엘라누스, 보고서 작성해줘', '보고서 작성해줘'],
  ['Hey Elanous, show my tasks', 'show my tasks'],
  ['엘라누스, 작업 중지', '작업 중지'],
] as const;
const conversations = [
  '민수야, 새 셸 열어줘', '지연 씨, 그 창 닫아줘', '팀장님 회의 자료 보내주세요', '여보세요 지금 어디야?',
  '네, 전화 받았습니다', '응, 나중에 전화할게', '회의 중 잠깐만 기다려줘', '통화 중이라서 이따 할게',
  '회의에서 새 셸 열어줘 라고 했어', '엘라누스, 새 셸 열어줘 라고 했대', '전화로 탭 삭제하라고 했어요',
  '민지가 “엘라누스, 창 닫아”라고 했어', '점심 먹으러 가자고', '다음 회의는 내일입니다', '회의 자료 공유할까요?',
  '그건 내가 할게', '엘라누스가 하는 일 맞죠?', 'She said Elanous, open a tab',
  '엘라누스, “작업 중지”라고 했어', '안녕하세요 잘 들리시나요?',
];
const unclear = ['새 셸 열어줘', '이거 좀', '저기 있잖아', '다음 거', 'open a tab'];

export async function runVoiceAddresseeProof(ctx: Parameters<SimWorldScenario['run']>[0], promiseScene = false): Promise<SimWorldScenarioOutcome> {
  const failures: string[] = [];
  const browser: string[] = [];
  let commandsExecuted = 0;
  let contextRecorded = 0;
  let askPrompted = 0;
  const onTranscript = createVoiceTranscriptHandler({
    submit: text => { commandsExecuted++; browser.push('command:' + text); },
    notify: text => {
      if (text.includes('지시인가요?')) { askPrompted++; browser.push('ask'); }
      else browser.push(text);
    },
    context: text => { contextRecorded++; browser.push('context:' + text); },
  });
  async function check(text: string, expected: string, quiet: boolean) {
    const events: string[] = [];
    onTranscript({ kind: 'partial', text });
    onTranscript({ kind: 'final', text });
    if (browser.length !== 1 || browser[0] !== expected) failures.push(JSON.stringify({ expected, browser }));
    browser.length = 0;
    // Signed PCM16 fixtures: a single near-silent sample and a normal sample.
    const sample = quiet ? Buffer.from([1, 0]) : Buffer.from([0, 64]);
    const mode = createVoiceMode({
      startCapture: async push => { push(sample); return true; },
      stopCapture() {}, writeKitty() {},
      transcribe: async pcm => ({ text: pcm.equals(sample) ? text : '' }),
      onTranscript: body => { events.push('command:' + body); },
      onContext: body => { events.push('context:' + body); },
      onIndicator: (_, label) => { if (label?.includes('지시인가요?')) events.push('ask'); },
    });
    try {
      mode.enter();
      mode.pressSpace();
      mode.releaseSpace();
      await new Promise<void>(resolve => setImmediate(resolve));
      const ok = mode.getState().kind === 'active' && events.length === 1 && events[0] === expected;
      ctx.recorder.event('voice.route', { quiet, expected: expected.split(':')[0], actual: events.map(e => e.split(':')[0]), ok });
      if (!ok) failures.push(JSON.stringify({ text, expected, events }));
    } finally { mode.dispose(); }
  }
  for (const [input, body] of promiseScene ? commands.slice(0, 9) : commands) await check(input, 'command:' + body, input === commands[0][0]);
  await check('엘라누스, 불 꺼', 'command:불 꺼', true);
  for (const input of ['오늘 날씨가 좋아', '밖에 비가 와요', '회의는 내일이야', '점심은 맛있었어']) {
    await check(input, 'context:' + input, true);
  }
  for (const input of conversations) await check(input, 'context:' + input, input === conversations[0]);
  for (const input of unclear) await check(input, 'ask', input === unclear[0]);
  const expectedCommands = promiseScene ? 10 : 11;
  if (commandsExecuted !== expectedCommands || contextRecorded !== 24 || askPrompted !== 5) {
    failures.push(`No shadow mode violation: expected ${expectedCommands} commands, 24 context, 5 asks; got ${commandsExecuted}/${contextRecorded}/${askPrompted}`);
  }
  onTranscript({ kind: 'final', text: '엘라누스, 주변 대화 보여줘' });
  if (browser.length !== 1 || browser[0] !== '엘라누스, “작업 중지”라고 했어 · 안녕하세요 잘 들리시나요?') {
    failures.push('PWA did not recall consecutive context locally');
  }
  return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-VOICE-ADDRESSEE-GATE-PROOF', title: 'Route addressed, ambient and unclear speech before dispatch', run: ctx => runVoiceAddresseeProof(ctx) },
];
