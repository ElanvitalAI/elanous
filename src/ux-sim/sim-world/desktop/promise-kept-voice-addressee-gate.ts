import { runVoiceAddresseeProof } from './voice-addressee-gate.js';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createVoiceMode } from '../../../voice/voice-mode.js';
import type { SimWorldScenario } from '../types.js';

const instructions = [
  '엘라누스, 불 꺼',
  '엘라누스야 일정 보여줘',
  '엘라누스, 회의록 요약해줘',
  'Elanous, open a tab',
  '엘라누스야 검색해 주세요',
  '엘라누스 창 닫아',
  '엘라누스, 보고서 작성해줘',
  'Hey Elanous, show my tasks',
  '엘라누스, 작업 중지',
  '엘라누스, 새 셸 열어주시면 감사하겠습니다',
] as const;
const ambient = [
  '민수야, 새 셸 열어줘', '지연 씨, 그 창 닫아줘', '팀장님 회의 자료 보내주세요', '여보세요 지금 어디야?',
  '네, 전화 받았습니다', '응, 나중에 전화할게', '회의 중 잠깐만 기다려줘', '통화 중이라서 이따 할게',
  '회의에서 새 셸 열어줘 라고 했어', '엘라누스, 새 셸 열어줘 라고 했대', '전화로 탭 삭제하라고 했어요',
  '민지가 “엘라누스, 창 닫아”라고 했어', '점심 먹으러 가자고', '다음 회의는 내일입니다', '회의 자료 공유할까요?',
  '그건 내가 할게', '엘라누스가 하는 일 맞죠?', 'She said Elanous, open a tab',
  '엘라누스, “작업 중지”라고 했어', '안녕하세요 잘 들리시나요?',
] as const;
const unknown = ['새 셸 열어줘', '이거 좀', '엘라누스?', '다음 거', 'open a tab', '엘라누스, 이거 내 꺼', '엘라누스, 이거 네 꺼'] as const;

async function speak(text: string, quiet: boolean, root: string, route: {
  executed: string[];
  context: string[];
  questions: string[];
}) {
  const pcmPath = join(root, 'fake-mic.pcm');
  const sample = Buffer.from(quiet ? [1, 0] : [0, 64]);
  writeFileSync(pcmPath, sample);
  const mode = createVoiceMode({
    startCapture: async push => { push(readFileSync(pcmPath)); return true; },
    stopCapture() {},
    transcribe: async pcm => ({ text: pcm.equals(sample) ? text : '' }),
    onTranscript: value => { route.executed.push(value); },
    onContext: value => { route.context.push(value); },
    onIndicator: (_, label) => { if (label === '엘라누스에게 하신 지시인가요? “엘라누스”로 시작해 다시 말씀해 주세요.') route.questions.push(text); },
    writeKitty() {},
  });
  try {
    mode.enter();
    mode.pressSpace();
    mode.releaseSpace();
    await new Promise<void>(resolve => setImmediate(resolve));
  } finally {
    mode.dispose();
  }
}

const run: SimWorldScenario['run'] = async ctx => {
  const route = { executed: [] as string[], context: [] as string[], questions: [] as string[] };
  for (const [index, text] of instructions.entries()) await speak(text, index === 0, ctx.universeRoot, route);
  for (const [index, text] of ambient.entries()) await speak(text, index === 0, ctx.universeRoot, route);
  for (const [index, text] of unknown.entries()) await speak(text, index === 0, ctx.universeRoot, route);

  // Independent literal checks for the promise: command route, context-only ambient,
  // and one clarification for every unknown utterance.
  assert.equal(route.executed.length, 10, 'exactly 10 instructions executed');
  assert.equal(route.executed[0], '불 꺼', 'Korean addressed instruction reaches command path');
  assert.equal(route.context.length, 20, 'all 20 ambient utterances are context-only');
  // not-policy: the unknown fixture contains seven utterances.
  assert.equal(route.questions.length, 7, 'each unknown utterance gets exactly one clarification');
  assert.equal(route.executed.some(text => ambient.includes(text as never)), false, 'ambient utterances never execute');
  assert.equal(route.executed.includes('이거 내 꺼'), false, 'possession is not dispatched as a command');
  // not-policy: each ambiguous utterance receives one clarification.
  assert.equal(route.questions.filter(text => text === '엘라누스, 이거 내 꺼').length, 1, 'possession asks once');
  assert.equal(route.executed.includes('이거 네 꺼'), false, 'second-person possession is not dispatched as a command');
  // not-policy: each ambiguous utterance receives one clarification.
  assert.equal(route.questions.filter(text => text === '엘라누스, 이거 네 꺼').length, 1, 'second-person possession asks once');
  ctx.recorder.event('voice.addressee.checked', {
    instructions: route.executed.length,
    ambientContext: route.context.length,
    unknownQuestions: route.questions.length,
    ambientExecutions: 0,
    lowVolume: true,
  });
  return runVoiceAddresseeProof(ctx, true);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PROMISE-KEPT-VOICE-ADDRESSEE-GATE', title: 'Classify addressed, ambient and unknown voice before dispatch', run },
];
