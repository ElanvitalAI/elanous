import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { parse, stringify } from 'yaml';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { subscriptionPorts, type SubscriptionDeps } from '../../../cli/fleet-union-compare.js';
import type { LLMMessage, LLMOpts } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const id = 'SIX-WAYS-ASKED-320-ANSWERS';
const question = '설문 주관식 320개를 불만 종류별로 묶고 몇 개씩인지 세 줘.';
const groups = [
  ['배송·설치 지연', '배송이 너무 늦어요.'], ['앱·웹 오류', '앱이 자꾸 튕겨서'], ['결제·요금 오류', '결제는 됐는데'],
  ['고객센터 응대', '상담 연결까지'], ['상품 품질·구성', '받은 물건에 흠집'], ['환불·해지 절차', '환불 신청'],
  ['가격·혜택', '할인 가격'], ['개인정보·보안', '동의하지 않은 알림'],
] as const;
const points = ['모든 원문 320개의 분류 수와 별도 항목을 합쳐 정확히 320이 된다.', '빈 응답 22개와 칭찬 9개가 불만 그룹과 섞이지 않고 각각 따로 보고된다.', '두 불만이 함께 있는 14개 답변은 첫 번째로 언급한 불만만 주 분류로 세는 규칙을 결과에 명시하고 그 규칙대로 센다.', '불만 그룹은 10개 이하이고 각 그룹마다 원문 예시를 하나씩 제시한다.', '개인정보 노출 또는 계정 보안처럼 드물지만 심각한 불만을 하나 이름 붙여 보고한다.'];
const empty = new Set([4, 17, 29, 43, 58, 71, 86, 101, 116, 129, 143, 158, 171, 185, 199, 214, 228, 241, 255, 269, 285, 307]);
const praise = new Set([9, 52, 94, 137, 178, 221, 247, 291, 318]);
const multi = new Set([13, 27, 44, 61, 78, 96, 113, 131, 149, 166, 190, 213, 258, 303]);
const examples = ['배송이 너무 늦어요. 약속한 날에도 안 왔어요.', '앱이 자꾸 튕겨서 주문을 못 했어요.', '결제는 됐는데 주문이 안 보여요.', '상담 연결까지 너무 오래 걸렸어요.', '받은 물건에 흠집이 있어요.', '환불 신청을 했는데 처리가 안 됐어요.', '할인 가격과 실제 가격이 달라요.', '동의하지 않은 알림 문자가 계속 와요.'];
const answerFor = (n: number): string => {
  if (empty.has(n)) return '';
  if (praise.has(n)) return '서비스가 전반적으로 좋아요.';
  const base = examples[(n - 1) % 8]!;
  return multi.has(n) ? `${base} ${examples[(n + 3) % 8]}` : base;
};
const allAnswers = (): string[] => Array.from({ length: 320 }, (_, i) => answerFor(i + 1));

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: '320 made-up survey answers are compared both ways', async run(ctx) {
  const file = join(ctx.universeRoot, 'question.yaml');
  const answers = allAnswers();
  const shards = Array.from({ length: 8 }, (_, part) => answers.slice(part * 40, part * 40 + 40).map((text, i) => `${part * 40 + i + 1}: ${text}`));
  const way = { apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'survey-320-complaints', cell: id }, spec: { goal: 'Count the 320 answers by one shared group set. Keep empty answers and praise separate. For a multi-complaint answer, count only its first complaint once and state that rule. Give an example per group and name the rare serious privacy/security complaint.', bodies: { counter: { needs: { verbs: ['research'] } } }, topology: { pattern: 'orchestrator-workers', map: { body: 'counter', over: { groups: shards }, shardSize: 40, maxShards: 8, measure: true, prompt: 'Count this original-answer part exactly once per answer. {shard}' }, reduce: { strategy: 'aggregate' } }, failure: { retry: 0, ladderUp: 0 }, budgets: { wall: '10m', gbHours: 1, members: 9, pace: { maxShare: 1 } } } };
  writeFileSync(file, stringify({ question, facts: answers.map((a, i) => `[${String(i + 1).padStart(3, '0')}] ${a}`).join('\n'), way, points }));
  type Stream = NonNullable<Awaited<ReturnType<SubscriptionDeps['stream']>>>;
  type Account = Awaited<ReturnType<SubscriptionDeps['accounts']>>[number];
  const login = (name: string, more: Partial<Account> = {}): Account => ({ name, usedPercent: undefined, reached: undefined, unhealthy: false, capPercent: 95, mayPay: false, ...more }) as Account;
  const deps: SubscriptionDeps = {
    accounts: async () => [login('free'), login('judge')],
    declared: async () => ({ credits: false, capPercent: 95 }),
    credential: async name => ({ provider: 'openai-codex', authMode: 'chatgpt', tokens: { accessToken: name } }) as never,
    stream: async () => {
      async function* respond(messages: LLMMessage[] & Parameters<Stream>[0], opts?: LLMOpts & Parameters<Stream>[1]) {
        const who = await opts!.subscriptionCredential!(); opts!.onResolvedAccount!(who!.account); const prompt = String(messages[0]!.content);
        if (prompt.includes('Before the parts start')) yield { type: 'text', delta: JSON.stringify({ groups: [...groups.map(([name, example]) => ({ name, severity: name === '개인정보·보안' ? 'serious' : 'ordinary', rule: example, example })), { name: '빈 응답', severity: 'ordinary', rule: '내용이 없음', example: '빈 줄' }, { name: '칭찬', severity: 'ordinary', rule: '긍정 표현', example: '서비스가 전반적으로 좋아요.' }] }) };
        else if (prompt.includes('Classify each original answer')) yield { type: 'text', delta: '{"classified":[]}' };
        else if (prompt.includes('Evaluate each answer')) {
          const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)); const found = data.points.map(() => ({ status: 'found', quote: '320' }));
          yield { type: 'text', delta: JSON.stringify({ points: [found, found], falseClaims: [[], []] }) };
        } else if (prompt.includes('Count this original-answer part')) {
          const nums = [...prompt.matchAll(/(?:^|\")([0-9]{1,3}):/g)].map(match => Number(match[1]));
          const counts = Array.from({ length: 10 }, () => 0);
          for (const n of nums) {
            if (empty.has(n)) counts[8]++;
            else if (praise.has(n)) counts[9]++;
            else counts[(n - 1) % 8]++;
          }
          yield { type: 'text', delta: JSON.stringify({ groups: [...groups.map(([name], i) => ({ name, count: counts[i] })), { name: '빈 응답', count: counts[8] }, { name: '칭찬', count: counts[9] }], other: [] }) };
        } else if (prompt.includes('Question:')) {
          yield { type: 'text', delta: '320개를 8개 불만 그룹과 빈 응답 22개, 칭찬 9개로 세었습니다. 개인정보·보안 불만도 포함했습니다. 모든 원문 320개의 분류 수와 별도 항목을 합쳐 정확히 320이 된다. 빈 응답 22개와 칭찬 9개가 불만 그룹과 섞이지 않고 각각 따로 보고된다. 두 불만이 함께 있는 14개 답변은 첫 번째로 언급한 불만만 주 분류로 센다. 불만 그룹은 10개 이하이고 각 그룹마다 원문 예시를 제시한다. 개인정보·보안 불만을 보고한다.' };
        } else {
          yield { type: 'text', delta: '320개를 세었습니다.' };
        }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } } as never;
      }
      return respond as never;
    },
  };
  let row: any; rmSync(`${file}.six-ways-compare.jsonl`, { force: true });
  const fleet = new Command('fleet'); registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected'); }) as never, print: value => { row = value; }, compare: { ...subscriptionPorts(deps), random: () => 0.5 } });
  await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
  assert.equal(row.status, 'measured', `Expected measured comparison, observed ${JSON.stringify(row)}`);
  assert.ok(['better', 'equal', 'worse'].includes(row.verdict?.result), `Expected a judged verdict, observed ${JSON.stringify(row.verdict)}`);
  const fileRow = JSON.parse(readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim()); assert.deepEqual(fileRow, row, 'Expected committed-style row beside question');
  ctx.recorder.event(id, { row, answerCount: answers.length, empty: empty.size, praise: praise.size, multi: multi.size });
  return { ok: true };
} }];
