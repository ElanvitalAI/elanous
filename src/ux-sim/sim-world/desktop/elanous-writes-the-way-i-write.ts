// ELANOUS-WRITES-THE-WAY-I-WRITE — A reply or a mail that Elanous drafts sounds like me
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { composeDaemonSystemPrompt } from '../../../boot/daemon-runtime.js';
import { handleWritingStyle } from '../../../nexus/api/writing-style.js';
import { WRITING_STYLE_PATH } from '../../../nexus/api/rest-route-paths.js';
import { readWritingStyleProfile } from '../../../writing-style/learn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PERSON_A_SENTENCES = [
  '안녕! 방금 파일 봤어',
  '안녕 이거 바로 고쳐야 해',
  '오늘 오후에 잠깐 보자',
  '내가 먼저 정리해서 줄게',
  '이건 좀 더 줄여야 해',
  '내일 아침에 다시 확인해',
  '지금 회의 끝나고 연락할게',
  '그 부분은 빼도 괜찮아',
  '자료는 아까 드라이브에 올렸어',
  '확인했으면 바로 답장해 줘',
  '점심 먹고 이어서 해 보자',
  '고마워 덕분에 빨리 끝났어',
];

const PERSON_B_SENTENCES = [
  '안녕하세요. 보내주신 프로젝트 제안서와 세부 일정표를 모두 꼼꼼하게 확인하였으며 진심으로 감사드립니다.',
  '안녕하세요. 말씀해 주신 예산 범위와 세부 요구사항은 내부 검토를 마친 뒤 빠르게 다시 안내드리겠습니다.',
  '안녕하세요. 이번 주 목요일 오후 정기 회의에서 주요 안건들을 차례대로 하나씩 함께 논의하고자 합니다.',
  '안녕하세요. 요청하신 분기별 실적 요약 문서는 내일 오전까지 빠짐없이 정리하여 메일로 공유드리겠습니다.',
  '안녕하세요. 지난 회의에서 전달해 주신 수정 의견은 최신 초안에 빠뜨리지 않고 전부 반영해 두었습니다.',
  '안녕하세요. 계약 조건과 납품 일정에 관하여 추가 확인이 필요한 부분이 있어 이렇게 정중히 연락드립니다.',
  '안녕하세요. 검토 과정에서 궁금하신 점이 있으시면 언제든지 편하신 시간에 회신해 주시면 감사하겠습니다.',
  '안녕하세요. 다음 주 월요일 오전 중으로 최종 승인 여부를 회신해 주시면 일정 진행에 큰 도움이 됩니다.',
  '안녕하세요. 관련 부서 담당자들과 일정을 충분히 조율한 뒤 확정된 내용을 다시 한 번 전달드리겠습니다.',
  '안녕하세요. 첨부해 드린 비교표를 참고하셔서 우선순위가 높은 항목부터 편하게 말씀해 주시면 좋겠습니다.',
  '안녕하세요. 바쁘신 와중에도 빠르게 자료를 정리해서 전달해 주셔서 업무 진행에 큰 도움이 되었습니다.',
  '안녕하세요. 말씀하신 내용에 맞추어 후속 진행 계획을 세세하게 정리한 뒤 다시 정식으로 보고드리겠습니다.',
];

function writeHistory(dir: string, sessionId: string, sentences: readonly string[], extraLines: readonly string[] = []): void {
  mkdirSync(dir, { recursive: true });
  const lines = [
    ...sentences.map((content) => JSON.stringify({ role: 'user', content })),
    JSON.stringify({ role: 'assistant', content: '다른 사람이나 봇이 쓴 문장은 제외되어야 합니다.' }),
    ...extraLines.map((content) => JSON.stringify({ role: 'user', content })),
  ];
  writeFileSync(join(dir, `${sessionId}.jsonl`), `${lines.join('\n')}\n`, 'utf8');
}

async function callWritingStyle(
  root: string,
  historyDir: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const req = new Request(`http://127.0.0.1${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handleWritingStyle(req, path, { root, historyDir });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELANOUS-WRITES-THE-WAY-I-WRITE',
    title: 'A reply or a mail that Elanous drafts sounds like me',
    async run(ctx) {
      const rootA = join(ctx.universeRoot, 'person-a');
      const histA = join(rootA, 'history');
      const rootB = join(ctx.universeRoot, 'person-b');
      const histB = join(rootB, 'history');

      // E1: Fewer sentences than policy.minSentences -> «아직 부족해요» and writes no page.
      writeHistory(histA, 's1', PERSON_A_SENTENCES.slice(0, 4));
      const tooFew = await callWritingStyle(rootA, histA, 'POST', `${WRITING_STYLE_PATH}/learn`, { scope: 'private' });
      if (tooFew.status !== 422 || tooFew.json.ok !== false || tooFew.json.message !== '아직 부족해요') {
        return simWorldFailure('E1 expected «아직 부족해요» on too few sentences', `expected status=422 message=아직 부족해요, observed ${JSON.stringify(tooFew)}`);
      }
      if (readWritingStyleProfile('private', rootA) !== null) {
        return simWorldFailure('E1 wrote a page when sentences were insufficient', 'expected null profile, observed saved file');
      }

      // U1 & C1 (Person A): 12 short 반말 sentences + excluded secret, code, pasted quote, other's name.
      writeHistory(histA, 's1', PERSON_A_SENTENCES, [
        'sk-ant-api03-secret-token-should-never-enter-profile-1234567890',
        'const secretCode = () => { return 42; };',
        '> From: boss@example.com pasted reply text',
        '김철수한테 따로 전해줘',
      ]);
      const learnA = await callWritingStyle(rootA, histA, 'POST', `${WRITING_STYLE_PATH}/learn`, {
        scope: 'private',
        otherNames: ['김철수'],
      });
      if (learnA.status !== 200 || learnA.json.ok !== true) {
        return simWorldFailure('Person A learn failed', `expected 200 ok=true, observed ${JSON.stringify(learnA)}`);
      }
      const profileA = readWritingStyleProfile('private', rootA);
      if (!profileA || !profileA.greetings.includes('안녕') || !profileA.endings.includes('반말') || !profileA.typicalLength.includes('짧음') || profileA.examples.length !== 3) {
        return simWorldFailure('Person A profile missing greeting/ending/length/examples', `observed ${JSON.stringify(profileA)}`);
      }
      if (profileA.body.includes('sk-ant') || profileA.body.includes('secretCode') || profileA.body.includes('boss@example.com') || profileA.body.includes('김철수')) {
        return simWorldFailure('Person A profile leaked excluded secret/code/pasted/otherName', profileA.body);
      }

      // U1 & C1 (Person B): 12 long 존댓말 sentences.
      writeHistory(histB, 's1', PERSON_B_SENTENCES);
      const learnB = await callWritingStyle(rootB, histB, 'POST', `${WRITING_STYLE_PATH}/learn`, { scope: 'work' });
      if (learnB.status !== 200 || learnB.json.ok !== true) {
        return simWorldFailure('Person B learn failed', `expected 200 ok=true, observed ${JSON.stringify(learnB)}`);
      }
      const profileB = readWritingStyleProfile('work', rootB);
      if (!profileB || !profileB.greetings.includes('안녕하세요') || !profileB.endings.includes('~습니다') || !profileB.typicalLength.includes('긴 편') || !profileB.speechLevel.includes('존댓말') || profileB.examples.length !== 3) {
        return simWorldFailure('Person B profile missing greeting/ending/length/speechLevel/examples', `observed ${JSON.stringify(profileB)}`);
      }

      // C1 & U1: Each asks for a reply to the same mail through the shipped daemon prompt composer.
      const mailAsk = '이 메일에 답장 초안 써 줘: 내일 회의 시간 변경 가능할까요?';
      const promptA = composeDaemonSystemPrompt('Base', { elanous: { writingStyleScope: 'private', writingStyleRoot: rootA } }, 'sess-a', mailAsk);
      const promptB = composeDaemonSystemPrompt('Base', { elanous: { writingStyleScope: 'work', writingStyleRoot: rootB } }, 'sess-b', mailAsk);
      if (!promptA.includes('[Writing Style Profile (private)') || !promptA.includes('반말') || !promptA.includes('approval before sending')) {
        return simWorldFailure('Person A reply draft request did not include private profile + approval guard', promptA);
      }
      if (!promptB.includes('[Writing Style Profile (work)') || !promptB.includes('존댓말') || !promptB.includes('approval before sending')) {
        return simWorldFailure('Person B reply draft request did not include work profile + approval guard', promptB);
      }

      // C2: Turned off (Person A) or deleted (Person B) -> next draft is asked for without it.
      const offA = await callWritingStyle(rootA, histA, 'PATCH', `${WRITING_STYLE_PATH}/private`, { enabled: false });
      if (offA.status !== 200) {
        return simWorldFailure('Failed to disable Person A profile', JSON.stringify(offA));
      }
      const promptAOff = composeDaemonSystemPrompt('Base', { elanous: { writingStyleScope: 'private', writingStyleRoot: rootA } }, 'sess-a', mailAsk);
      if (promptAOff.includes('[Writing Style Profile')) {
        return simWorldFailure('C2 failed: disabled profile still included in next draft request', promptAOff);
      }

      const delB = await callWritingStyle(rootB, histB, 'DELETE', `${WRITING_STYLE_PATH}/work`);
      if (delB.status !== 200 || delB.json.removed !== true || readWritingStyleProfile('work', rootB) !== null) {
        return simWorldFailure('Failed to delete Person B profile', JSON.stringify(delB));
      }
      const promptBDel = composeDaemonSystemPrompt('Base', { elanous: { writingStyleScope: 'work', writingStyleRoot: rootB } }, 'sess-b', mailAsk);
      if (promptBDel.includes('[Writing Style Profile')) {
        return simWorldFailure('C2 failed: deleted profile still included in next draft request', promptBDel);
      }

      ctx.recorder.event('desktop.writing-style', {
        e1: tooFew.json.message,
        aLength: profileA.typicalLength,
        bLength: profileB.typicalLength,
        c2OffExcluded: !promptAOff.includes('[Writing Style Profile'),
        c2DelExcluded: !promptBDel.includes('[Writing Style Profile'),
      });
      return { ok: true };
    },
  },
];
