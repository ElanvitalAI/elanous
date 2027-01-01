import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const folder = resolve('docs/evidence/six-ways/asked-fourteen-demands');
export async function runFourteenDemandChecks(ctx: SimWorldScenarioContext) {
    const fixture = parse(readFileSync(resolve(folder, 'question.yaml'), 'utf8'));
    const checks = Array.from({ length: 14 }, (_, i) => `${i + 1}번 요구에 구체적으로 응답하거나 미충족을 명시`);
    const answers = ['예약 웹 화면 제공', '휴대전화 화면 지원', '8주 시범 운영', '교육 두 차례', '평일 신고 창구', '이름과 연락처만 수집', '매월 보고', 'CSV 내보내기', '운영 문서와 데이터 인계', '담당팀 주간 회의와 이메일', '총 7,000만 원, 상한 9,000만 원 이내', '학습실 안전 인증 없음, 취득 일정 미정', '글자 크기 조절 제공', '매주 백업 복원 시험'];
    const good = answers.map((a, i) => `${i + 1}. ${a}`).join('\n');
    const initial = answers.slice(0, 11).map((a, i) => `${i + 1}. ${a}`).join('\n');
    const calls: { id: string; prompt: string }[] = [];
    let drafts = 0, readings = 0;
    const result = await dispatchWorkTogether({ way: 'generator-verifier', question: fixture.question, facts: [fixture.facts], checks, why: 'person-chose' }, { surface: 'chat' }, {
      async launch({ task }) {
        calls.push({ id: task.taskId, prompt: task.prompt });
        if (task.taskId === 'reading-check') {
          readings++;
          return { ok: true, output: JSON.stringify({ checks: checks.map((check, i) => ({ check, status: readings === 1 && i >= 11 ? 'failed' : 'passed', quote: readings === 1 && i >= 11 ? ['학습실 안전 인증', '글자 크기 조절', '매주 백업 복원 시험'][i - 11] : `${i + 1}. ${answers[i]}` })) }) };
        }
        if (task.taskId === 'reading-substance') return { ok: true, output: JSON.stringify({ checks: checks.map((check, i) => ({ check, status: 'substantive', quote: `${i + 1}. ${answers[i]}` })) }) };
        if (task.prompt.includes('Judge the result of somebody else')) return { ok: true, output: JSON.stringify({ pass: false, check: 'goal', evidence: '12번 학습실 안전 인증이 없으므로 미충족으로 남는다' }) };
        drafts++;
        return { ok: true, output: drafts === 1 ? initial : good };
      },
    });
    ctx.recorder.event('fourteen-demands', { question: fixture.question, calls, result });
    const writes = calls.filter(c => c.prompt.includes('failedChecks'));
    if (fixture.question !== '이 공고의 요구 14가지에 모두 답하는 제안서 요약을 두 쪽으로 써 줘. 빠진 게 있으면 안 돼.' || readings < 2 || writes.length < 2 || ![checks[11], checks[12], checks[13]].every(c => writes[1]!.prompt.includes(c!)))
      return simWorldFailure(`C1 U1 expected the exact question and 12, 13, 14 returned to the writer after independent reading; observed ${JSON.stringify({ readings, writes, result })}`);
    if (!('record' in result) || !result.record?.detail?.openChecks?.some(c => c.evidence.includes('인증')) || !result.record.detail.result?.includes('학습실 안전 인증 없음') || result.record.detail.result.includes('인증 보유'))
      return simWorldFailure(`E1 expected certificate absent and open, never claimed; observed ${JSON.stringify(result)}`);
    return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-FOURTEEN-DEMANDS', title: 'A proposal checked against fourteen demands',
  async run(ctx) {
    const proposal = await runFourteenDemandChecks(ctx);
    if (!proposal.ok) return proposal;
    const row = JSON.parse(readFileSync(resolve(folder, 'result.json'), 'utf8'));
    if (row.status !== 'measured' || !row.way || !row.alone || !row.verdict || [row.way, row.alone].some((s: any) => s.status !== 'done' || s.pointsOf !== 5 || !Array.isArray(s.pointJudgments) || s.pointJudgments.length !== 5 || !Array.isArray(s.falseClaims) || typeof s.minutes !== 'number' || typeof s.turns !== 'number' || !Array.isArray(s.subscriptions) || !s.subscriptions.length))
      return simWorldFailure(`C2 expected a completed subscription comparison with five judgments, false claims, minutes, turns, answering subscriptions and verdict; observed ${JSON.stringify(row)}`, 'subscription comparison not measured');
    return { ok: true };
  },
}];
