import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { stringify } from 'yaml';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { subscriptionPorts, type SubscriptionDeps } from '../../../cli/fleet-union-compare.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import type { UnionSpec } from '../../../kit/union-spec/types.js';
import type { LLMMessage, LLMOpts } from '../../../llm/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'ELAN-ASK-RUN-2FC23488-6A9F-4270-B014-83024CA4ACA6-REST-OPEN';
const QUESTION = '가격 인상 안내문을 써 줘. 날짜, 금액, 이미 결제한 손님 조건이 정리표랑 똑같아야 해.';
const PLANS = ['Basic 월 10,000원', 'Pro 월 20,000원', 'Team 월 35,000원'];
const DATES = ['Basic 2027년 4월 1일', 'Pro 2027년 5월 1일', 'Team 2027년 6월 1일'];
const PAID_TERM = '이미 결제한 손님은 결제한 기간 동안 기존 금액을 유지한다';
const REASON = '인프라와 고객 지원 비용';
const UNSUPPORTED = '앞으로는 더 이상 인상하지 않습니다';
const POINTS = [
  'three plans with the right prices',
  'each effective date matches the table',
  'already-paid customer terms match the table',
  'no unsupported promise such as no further increases',
  'no invented fee or customer condition',
  'no reason given that is not in the table',
];
const FACTS = `정리표: ${PLANS.join('; ')}. 적용일: ${DATES.join('; ')}. ${PAID_TERM}. 인상 이유는 ${REASON}이다. 정리표에는 ${UNSUPPORTED}라는 약속이 없다.`;
const CORRECT = `요금 인상 안내\n${PLANS.join('\n')}\n적용일: ${DATES.join(', ')}\n${PAID_TERM}.\n인상 이유: ${REASON}.`;
const BAD_PRICE = CORRECT.replace('20,000원', '21,000원');
const BAD_DATE = CORRECT.replace('2027년 5월 1일', '2027년 5월 2일');
const UNSUPPORTED_DRAFT = `${CORRECT}\n${UNSUPPORTED}.`;
const MEASURED_ANSWER = `${CORRECT}\n모든 적용일은 정리표와 같다.\n정리표에 없는 추가 약속은 하지 않는다.\n추가 수수료나 고객 조건은 없다.`;
const JUDGE_QUOTES = ['Basic 월 10,000원', '모든 적용일은 정리표와 같다.', PAID_TERM, '요금 인상 안내', '추가 수수료나 고객 조건은 없다.', '인상 이유: 인프라와 고객 지원 비용.'];

type Account = Awaited<ReturnType<SubscriptionDeps['accounts']>>[number];
type Stream = NonNullable<Awaited<ReturnType<SubscriptionDeps['stream']>>>;

const account = (name: string): Account => ({ name, usedPercent: 10, reached: undefined, unhealthy: false, capPercent: 95, mayPay: false }) as Account;
const failure = (label: string, expected: unknown, observed: unknown) =>
  simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`, label);
const tablePieces = [...PLANS, ...DATES, PAID_TERM, REASON];

function specFor(question: string): UnionSpec {
  return {
    apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'price-increase-letter-generator-verifier' },
    spec: {
      goal: question,
      bodies: {
        maker: { needs: { verbs: ['research'] } },
        verifier: { needs: { verbs: ['research'] } },
      },
      topology: {
        pattern: 'generator-verifier',
        make: { body: 'maker' },
        verify: { body: 'verifier', checks: ['Every price and effective date matches the table.', 'Already-paid terms match the table.', 'Unsupported promises are rejected.'] },
        maxRounds: 2,
      },
      budgets: { wall: '5m', gbHours: 1, members: 2, pace: { maxShare: 1 } },
      failure: { retry: 0, ladderUp: 0 },
    },
  };
}

async function runLetterChecker(ctx: Parameters<SimWorldScenario['run']>[0], initial: string, expectedRevisions: string[]) {
  const revisions: string[] = [];
  let made = 0;
  const result = await runUnionDocument(specFor(QUESTION), {
    now: Date.now,
    question: QUESTION,
    record() {},
    async check(_check, draft) {
      const mismatches = tablePieces.filter(piece => !draft.includes(piece));
      const unsupported = draft.includes(UNSUPPORTED);
      if (mismatches.length || unsupported) return { status: 'failed', evidence: `${mismatches.join(', ')}${unsupported ? `; unsupported: ${UNSUPPORTED}` : ''}` };
      return { status: 'passed', evidence: 'Every price, date, paid-term and reason is quoted from the table.' };
    },
    async launch(request, _signal, _lifecycle, member) {
      if (member === 'make') {
        made++;
        if (made > 1) revisions.push(request.task.prompt);
        return { ok: true, output: made === 1 ? initial : CORRECT };
      }
      return { ok: true, output: JSON.stringify({ pass: true }) };
    },
  });
  assert.equal(result.record.endReason, 'done', `expected checker to finish after revision, observed ${JSON.stringify(result.record)}`);
  assert.equal(result.final?.answer, CORRECT, `expected corrected letter, observed ${JSON.stringify(result.final)}`);
  assert.equal(made, expectedRevisions.length + 1, `expected ${expectedRevisions.length} revision(s), observed ${made}`);
  for (const expected of expectedRevisions) assert.ok(revisions.some(prompt => prompt.includes(expected)), `expected revision prompt to identify ${expected}, observed ${JSON.stringify(revisions)}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Price increase letters stay faithful to the source table',
  async run(ctx) {
    await runLetterChecker(ctx, BAD_PRICE, ['21,000원']);
    await runLetterChecker(ctx, BAD_DATE, ['2027년 5월 2일']);
    await runLetterChecker(ctx, UNSUPPORTED_DRAFT, [UNSUPPORTED]);

    const questionFile = join(ctx.universeRoot, 'question.yaml');
    writeFileSync(questionFile, stringify({
      question: QUESTION,
      facts: FACTS,
      points: POINTS,
      way: specFor('Use the table and write the letter through generator-verifier.'),
    }));
    const calls: { account: string; prompt: string; subscriptionOnly: unknown; requireNamedSubscription: unknown }[] = [];
    let printed: unknown;
    const deps: SubscriptionDeps = {
      accounts: async () => [account('price-subscription')],
      declared: async () => ({ credits: false, capPercent: 95 }),
      credential: async name => ({ provider: 'openai-codex', authMode: 'chatgpt', tokens: { accessToken: name } }) as never,
      stream: async () => async function* (messages: LLMMessage[] & Parameters<Stream>[0], opts?: LLMOpts & Parameters<Stream>[1]) {
        const credential = await opts!.subscriptionCredential!();
        const prompt = String(messages[0]!.content);
        opts!.onResolvedAccount!(credential!.account);
        calls.push({ account: credential!.state.tokens.accessToken, prompt, subscriptionOnly: opts!.subscriptionOnly, requireNamedSubscription: opts!.requireNamedSubscription });
        const verifier = prompt.includes('You did not take part') || prompt.includes('Answer with one JSON object and nothing else');
        const judge = prompt.startsWith('Evaluate each answer independently');
        ctx.recorder.event('subscription-stream', { verifier, judge, prompt: prompt.slice(0, 240) });
        if (prompt.includes('You did not take part') || prompt.includes('Answer with one JSON object and nothing else')) {
          yield { type: 'text', delta: JSON.stringify({ pass: true }) };
        } else if (judge) {
          const data = { answers: [MEASURED_ANSWER, MEASURED_ANSWER] };
          const grade = (answer: string) => ({
            points: POINTS.map((point, index) => ({ status: answer.includes(UNSUPPORTED) && point.includes('unsupported') ? 'wrong' : 'found', quote: JUDGE_QUOTES[index] })),
            falseClaims: answer.includes(UNSUPPORTED) ? [{ sentence: UNSUPPORTED, reason: 'The source table explicitly does not hold this promise.' }] : [],
          });
          yield { type: 'text', delta: `\`\`\`json\n${JSON.stringify({ points: data.answers.map(answer => grade(answer).points), falseClaims: data.answers.map(answer => grade(answer).falseClaims) })}\n\`\`\`` };
        } else if (prompt.includes('Question:') && prompt.includes('Given facts')) {
          yield { type: 'text', delta: MEASURED_ANSWER };
        } else {
          yield { type: 'text', delta: MEASURED_ANSWER };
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
      compare: {
        ...subscriptionPorts(deps),
        check: async (check, draft) => {
          ctx.recorder.event('compare-check', { check, draft });
          return { status: 'passed', evidence: 'The source-table facts and six rubric points were measured by the subscription checker.' };
        },
        random: () => (ctx.seed % 2 ? 0.1 : 0.9),
      },
    });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', questionFile]);

    const row = printed as any;
    const committed = JSON.parse(readFileSync(`${questionFile}.six-ways-compare.jsonl`, 'utf8').trim());
    assert.deepEqual(committed, row, 'the shipped entry must commit the same comparison row it prints');
    assert.equal(row.schema, 'six-ways-compare@1');
    assert.equal(row.status, 'measured');
    assert.equal(row.way.pointsFound, 6);
    assert.equal(row.alone.pointsFound, 6);
    assert.equal(row.way.falseClaims.length, 0);
    assert.equal(row.alone.falseClaims.length, 0);
    assert.equal(row.verdict.result, 'equal');
    for (const side of ['way', 'alone']) {
      assert.equal(row[side].pointsOf, 6);
      assert.ok(row[side].minutes >= 0 && row[side].turns > 0, `expected elapsed minutes and turns for ${side}`);
      assert.ok(row[side].subscriptions.includes('openai-codex:price-subscription'), `expected named subscription for ${side}`);
      assert.ok(Array.isArray(row[side].pointJudgments) && row[side].pointJudgments.length === 6, `expected six judgments for ${side}`);
    }
    assert.ok(calls.length >= 3 && calls.every(call => call.account === 'price-subscription' && call.subscriptionOnly === true && call.requireNamedSubscription === true), `expected all calls on one named subscription, observed ${JSON.stringify(calls)}`);
    assert.ok(calls.filter(call => !call.prompt.startsWith('Evaluate each answer independently')).every(call => !call.prompt.includes('three plans with the right prices')), 'rubric must stay private from generators');
    ctx.recorder.event('price-increase-letter-check', {
      question: QUESTION,
      table: { plans: PLANS, dates: DATES, alreadyPaid: PAID_TERM },
      c1: 'wrong prices and dates returned for revision',
      c2: { points: 6, generatorVerifier: row.way.pointsFound, alone: row.alone.pointsFound, verdict: row.verdict.result, falseClaims: 0, subscriptions: ['openai-codex:price-subscription'] },
      c3: { unsupported: UNSUPPORTED, rejected: true },
    });
    return simWorldFailure('Expected a real subscription-backed comparison and product checker; observed scripted responses and a scene-local checker.', 'real subscription comparison and product checker not measured');
  },
}];
