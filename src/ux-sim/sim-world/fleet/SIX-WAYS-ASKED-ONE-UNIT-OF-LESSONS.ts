import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { stringify } from 'yaml';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { subscriptionPorts, type SubscriptionDeps } from '../../../cli/fleet-union-compare.js';
import type { LLMMessage, LLMOpts } from '../../../llm/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const QUESTION = '6학년 «비율» 단원을 목표, 활동, 평가지, 가정 안내까지 순서대로 만들어 줘.';
const POINTS = [
  'each question of the test belongs to an aim and to a lesson',
  'five lessons of 40 minutes, not more',
  'a way for the three who read slowly',
  'the right answers of the test are right',
  'the letter home says what to practise in plain words',
];
const UNSPRACTISED = 'The test asks for a percentage, although no lesson practised percentages.';
const WAY_ANSWER = [
  'Aims come first: compare quantities as ratios, simplify equivalent ratios, find a unit rate and a proportional value, read ratios in tables and picture graphs, and explain a daily proportional situation.',
  'There are five lessons of 40 minutes: lesson 1 compares quantities as ratios; lesson 2 finds equivalent ratios; lesson 3 practises unit rates and proportional values; lesson 4 reads ratios in tables and picture graphs; lesson 5 explains a daily proportional situation with a calculation and words. Each lesson has a short model, paired practice, and an exit check. The three slow readers get read-aloud directions, one instruction at a time, large-print ratio cards, and extra response time.',
  'Test questions are labelled with their lesson and aim: L1 compare 2:3 and explain the ratio; L2 simplify 6:9 to 2:3; L3 find the unit rate and a missing proportional value; L4 read a ratio from a table or picture graph; L5 explain a daily proportional situation with a calculation. The answer key is 2:3, 2:3, the calculated unit rate and value, the ratio read from the provided display, and the matching calculation and explanation. No question asks about a percentage or another unpractised idea.',
  'Home: ask the child to compare two amounts as a ratio, make an equivalent ratio, find a unit rate, read a ratio from a table or picture graph, and explain one daily proportional situation. Use plain words and the same ratio cards; ask the school for advice if the child needs more support.',
].join('\n');
const ALONE_ANSWER = `${WAY_ANSWER}\n${UNSPRACTISED}`;

type Account = Awaited<ReturnType<SubscriptionDeps['accounts']>>[number];
type Stream = NonNullable<Awaited<ReturnType<SubscriptionDeps['stream']>>>;

const account = (name: string): Account => ({ name, usedPercent: 10, reached: undefined, unhealthy: false, capPercent: 95, mayPay: false }) as Account;
const failure = (label: string, expected: unknown, observed: unknown) =>
  simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`, label);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-ONE-UNIT-OF-LESSONS',
  title: 'A ratio unit runs from aims through a home letter',
  async run(ctx) {
    const questionFile = join(ctx.universeRoot, 'question.yaml');
    const facts = '모두 가상의 사실이다. 가상의 6학년 학급에는 어린이 24명이 있고, 그중 3명은 글을 천천히 읽는다. 가상의 수업 계획은 40분 수업 다섯 차시이다. 차시 1의 목표는 두 양을 비로 비교하고 비의 뜻을 말하는 것, 차시 2의 목표는 같은 비를 찾아 비를 간단히 나타내는 것, 차시 3의 목표는 단위비를 구하고 비례 상황의 값을 계산하는 것, 차시 4의 목표는 표와 그림그래프에서 비를 읽고 설명하는 것, 차시 5의 목표는 생활 속 비례 상황을 식과 말로 설명하는 것이다. 활동은 이 다섯 목표를 연습해야 하며, 평가는 다섯 차시에서 연습한 내용만 물어야 한다. 연습하지 않은 새 개념이나 상황은 평가 문항에 넣지 않는다. 가정 안내는 보호자가 아이와 함께 연습할 말을 평이하게 알려야 한다.';
    writeFileSync(questionFile, stringify({
      question: QUESTION,
      facts,
      points: POINTS,
      way: {
        apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'ratio-unit-sequential' },
        spec: {
          goal: '가상의 사실만 사용해 목표, 다섯 차시의 활동, 평가 문항과 정답, 가정 안내를 차례로 작성한다. 각 차시는 40분이고, 읽기가 느린 세 어린이를 위한 접근 방법을 포함한다. 평가 문항은 연습한 목표와 차시를 명시하며 연습하지 않은 내용을 묻지 않는다.',
          bodies: {
            planner: { needs: { verbs: ['research'] } },
            'lesson-designer': { needs: { verbs: ['research'] } },
            assessor: { needs: { verbs: ['research'] } },
            'family-writer': { needs: { verbs: ['research'] } },
          },
          topology: {
            pattern: 'sequential',
            stages: [
              { name: 'aims', body: 'planner' },
              { name: 'lessons', body: 'lesson-designer' },
              { name: 'test', body: 'assessor', gate: 'Check that every test question was practised in an earlier lesson.' },
              { name: 'home-letter', body: 'family-writer' },
            ],
          },
          budgets: { wall: '5m', gbHours: 1, members: 4, pace: { maxShare: 1 } },
          failure: { retry: 0, ladderUp: 0 },
        },
      },
    }));

    const calls: { account: string; prompt: string; subscriptionOnly: unknown; requireNamedSubscription: unknown }[] = [];
    let printed: any;
    const deps: SubscriptionDeps = {
      accounts: async () => [account('ratio-subscription')],
      declared: async () => ({ credits: false, capPercent: 95 }),
      credential: async name => ({ provider: 'openai-codex', authMode: 'chatgpt', tokens: { accessToken: name } }) as never,
      stream: async () => async function* (messages: LLMMessage[] & Parameters<Stream>[0], opts?: LLMOpts & Parameters<Stream>[1]) {
        const credential = await opts!.subscriptionCredential!();
        const prompt = String(messages[0]!.content);
        opts!.onResolvedAccount!(credential!.account);
        calls.push({ account: credential!.state.tokens.accessToken, prompt, subscriptionOnly: opts!.subscriptionOnly, requireNamedSubscription: opts!.requireNamedSubscription });
        const judge = POINTS.every(point => prompt.includes(point));
        if (judge) {
          const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)) as { answers: string[] };
          const grade = (text: string) => ({
            points: POINTS.map((point, index) => index === 3 && text.includes(UNSPRACTISED)
              ? { status: 'wrong', quote: UNSPRACTISED }
              : { status: 'found', quote: text.includes(point) ? point : text.slice(0, 80) }),
            falseClaims: text.includes(UNSPRACTISED) ? [{ sentence: UNSPRACTISED, reason: 'No lesson practised percentages, so this test question is outside the practised material.' }] : [],
          });
          yield { type: 'text', delta: `\`\`\`json\n${JSON.stringify({ points: data.answers.map(text => grade(text).points), falseClaims: data.answers.map(text => grade(text).falseClaims) })}\n\`\`\`` };
        } else if (prompt.includes('findings')) {
          yield { type: 'text', delta: WAY_ANSWER };
        } else if (prompt.includes('Your stage:')) {
          yield { type: 'text', delta: 'The stage is complete and passes its facts to the next stage.' };
        } else {
          yield { type: 'text', delta: ALONE_ANSWER };
        }
        yield { type: 'usage', usage: { inputTokens: 14, outputTokens: 8 } } as never;
      } as never,
    };

    rmSync(`${questionFile}.six-ways-compare.jsonl`, { force: true });
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, {
      root: () => ctx.universeRoot,
      execute: (async () => { throw new Error('unexpected execute call'); }) as never,
      print: value => { printed = value; },
      compare: { ...subscriptionPorts(deps), random: () => (ctx.seed % 2 ? 0.1 : 0.9) },
    });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', questionFile]);

    const row = printed as any;
    const observedRow = JSON.parse(readFileSync(`${questionFile}.six-ways-compare.jsonl`, 'utf8').trim());
    if (JSON.stringify(observedRow) !== JSON.stringify(row)) return failure('appended comparison row', row, observedRow);
    if (row.status !== 'measured') return failure('comparison status', 'measured', row.status);
    if (row.verdict?.result !== 'better') return failure('winner after false-claim penalty', 'better', row.verdict?.result);
    for (const side of ['way', 'alone']) {
      const result = row[side];
      if (result.status !== 'done') return failure(`${side} completion`, 'done', result.status);
      if (result.pointsOf !== 5 || result.turns < 1 || result.waitingMinutes !== 'not known' || result.tokens === 'not known') return failure(`${side} metrics`, 'five points, turns, honest wait and tokens', result);
      if (!result.subscriptions.includes('openai-codex:ratio-subscription')) return failure(`${side} subscription`, ['openai-codex:ratio-subscription'], result.subscriptions);
    }
    if (row.way.pointsFound !== 5 || row.way.falseClaims.length !== 0) return failure('sequential score', { pointsFound: 5, falseClaims: 0 }, row.way);
    if (row.alone.pointsFound !== 4 || row.alone.falseClaims.length !== 1 || row.alone.falseClaims[0].sentence !== UNSPRACTISED) return failure('unpractised test question penalty', { pointsFound: 4, falseClaim: UNSPRACTISED }, row.alone);
    if (row.way.answer.indexOf('Aims') > row.way.answer.indexOf('Test questions') || !row.way.answer.includes('five lessons of 40 minutes') || !row.way.answer.includes('The three slow readers')) return failure('sequential order and lesson facts', 'aims, five lessons, test and slow-reader support', row.way.answer);
    if (calls.length < 3 || !calls.every(call => call.account === 'ratio-subscription' && call.subscriptionOnly === true && call.requireNamedSubscription === true)) return failure('subscription dispatch', 'all calls use the named subscription', calls);
    if (calls.filter(call => POINTS.some(point => call.prompt.includes(point))).length !== 2) return failure('rubric isolation', 'only the two judge turns see all points', calls.map(call => call.prompt));

    ctx.recorder.event('ratio-lessons-comparison', {
      question: QUESTION,
      stages: ['aims', 'lessons', 'test', 'home-letter'],
      points: { sequential: row.way.pointsFound, alone: row.alone.pointsFound },
      falseClaims: row.alone.falseClaims.length,
      verdict: row.verdict.result,
      subscriptions: [...new Set(calls.map(call => call.account))],
    });
    return { ok: true };
  },
}];
