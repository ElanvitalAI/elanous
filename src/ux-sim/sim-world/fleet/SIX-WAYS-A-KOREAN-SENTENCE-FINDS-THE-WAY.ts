import assert from 'node:assert/strict';
import { chooseUnionPlan } from '../../../kit/union-spec/document.js';
import type { SimWorldScenario } from '../types.js';

const cases: Record<string, string[]> = {
  'group-chat': ['찬반으로 토론해 줘', '이 제안의 찬반을 이야기해 줘', '양쪽 입장을 논해 줘', '서로 번갈아 의견을 말해 줘', '두 사람이 토론해 줘', '찬반 의견을 비교해 줘', '양쪽 입장에서 이야기해 줘', '번갈아 주장해 줘', '토론하면서 문제를 풀어 줘', '찬반을 토론하고 check 해 줘'],
  'generator-verifier': ['확인해 줄 사람을 따로 두어 줘', '틀린 데 없는지 따로 확인해 줘', '답을 쓰고 확인해 줄 사람을 배정해 줘', '계산 후 틀린 데 없는지 따로 확인해 줘', '검토를 위해 확인해 줄 사람이 필요해', '문서에 틀린 데 없는지 따로 확인 부탁해', '확인해 줄 사람을 붙여 줘', '코드를 짜고 확인해 줄 사람을 정해 줘', '보고서에 틀린 데 없는지 따로 확인해', '결과를 확인해 줄 사람을 찾아 줘'],
  'orchestrator-workers': ['일을 나눠서 해 줘', '각각 맡아 작업해 줘', '문제를 나누어서 풀어 줘', '자료를 나눠서 정리해 줘', '각자 각각 맡아 조사해 줘', '보고서를 나눠서 작성해 줘', '항목을 나누어서 처리해 줘', '영역을 각각 맡아 줘', '파일을 나눠서 분석해 줘', '두 업무를 각각 맡아 진행해 줘'],
  handoff: ['담당에게 넘겨 줘', '다른 사람이 이어받아 줘', '이 작업을 담당에게 넘겨', '다음 사람이 이어받아 처리해', '검토 후 담당에게 넘겨 줘', '전문가가 이어받아 해결해 줘', '고객 문의를 담당에게 넘겨', '작업을 이어받아 마무리해 줘', '문제를 담당에게 넘겨 처리해', '다른 담당자가 이어받아 답해'],
  sequential: ['차례로 작업해 줘', '단계별로 진행해 줘', '과정을 차례대로 수행해 줘', '작업을 차례로 해 줘', '단계별로 만들고 검토해 줘', '두 단계를 차례대로 해 줘', '절차를 차례로 수행해', '단계별로 조립해 줘', '단계별로 처리해 줘', '순서를 지켜 차례로 해 줘'],
  blackboard: ['같이 찾아 보며 정리해 줘', '서로 본 것을 나누며 조사해 줘', '자료를 같이 찾아 보며 풀어 줘', '서로 본 것을 나누며 답을 찾아', '같이 찾아 보며 단서를 모아 줘', '서로 본 것을 나누며 협력해 줘', '팀이 같이 찾아 보며 분석해', '서로 본 것을 나누며 정리해', '같이 찾아 보며 해결해 줘', '서로 본 것을 나누며 문제를 풀어 줘'],
  alone: ['이 표 확인해 줘', '먼저 요약해 줘', '각각 무슨 뜻이야?', '이 문장 번역해 줘', '오늘 날씨가 어때?', '이 숫자 확인해 줘', '먼저 이 글을 읽어 줘', '각각 가격이 얼마야?', '다음 날짜가 언제야?', '이 코드 설명해 줘', '이 단어 뜻이 뭐야?', '짧게 정리해 줘', '이 목록에서 하나 골라 줘', '확인 부탁해', '이메일 써 줘', '제목을 추천해 줘', '어느 쪽이 더 커?', '먼저 답을 알려 줘', '각각의 이름이 뭐야?', '다음 문장을 고쳐 줘'],
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-KOREAN-SENTENCE-FINDS-THE-WAY', title: 'Korean requests choose a way or one AI',
  async run() {
    for (const [expected, jobs] of Object.entries(cases)) for (const job of jobs) {
      const plan = chooseUnionPlan(job);
      assert.equal(plan.pattern, expected, `${job}: expected ${expected}, observed ${plan.pattern}`);
      assert.ok(plan.reason.trim(), `${job}: expected a reason for ${expected}, observed ${JSON.stringify(plan.reason)}`);
    }
    return { ok: true };
  },
}];
