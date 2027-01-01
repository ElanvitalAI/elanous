import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../runner.js';
import { runAppBuild } from '../../agent/app-build-plugin.js';
import {
  buildBoundedInterviewCard,
  defaultRfcForkQuestions,
  detectInterviewMode,
  runBoundedInterview,
  type BoundedInterviewCard,
} from './bounded-interview.js';
import { ARCHITECTURE_SECTIONS } from './contracts.js';
import { createSourcePlanningRegistry } from '../capability-providers/source-planning.js';
import { decideApp } from '../../app-rules/decide.js';
import { loadAppRules } from '../../app-rules/load.js';
import { questionSet, ruleAnswers } from '../../app-questions/questions.js';

let inheritedRuntimeRoot: string | undefined;
beforeAll(() => {
  inheritedRuntimeRoot = process.env.ELANOUS_RUNTIME_ROOT;
  process.env.ELANOUS_RUNTIME_ROOT = resolve(import.meta.dir, '../../..');
});
afterAll(() => {
  if (inheritedRuntimeRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
  else process.env.ELANOUS_RUNTIME_ROOT = inheritedRuntimeRoot;
});

describe('APP-BUILD-INTERVIEW-BOUNDED', () => {
  test('card keeps optional reasons and change conditions without changing old cards', () => {
    const card = buildBoundedInterviewCard({ ask: 'Build an app', assumptions: [
      { statement: 'Use a file', source: 'assumed', why: 'A file stores records.', leaveWhen: 'More than one computer must write.' },
      { statement: 'A feature', source: 'assumed' },
    ] });
    expect(card.assumptions).toEqual([
      { id: 'a1', statement: 'assumed: Use a file', source: 'assumed', why: 'A file stores records.', leaveWhen: 'More than one computer must write.' },
      { id: 'a2', statement: 'assumed: A feature', source: 'assumed' },
    ]);
  });
  test('one-line ticketing ask produces a single-round card with <=2 fork questions (2-4 choices + default) and assumed list', () => {
    const ask = '콘서트 티케팅 웹앱 만들어줘';
    const extraQuestions = [
      ...defaultRfcForkQuestions(ask),
      {
        id: 'third-question-trimmed',
        prompt: '세 번째 질문은 기본 모드에서 잘려야 함',
        options: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        recommendedOptionId: 'a',
      },
    ];
    const card = buildBoundedInterviewCard({
      ask,
      questions: extraQuestions.slice(0, 2),
      assumptions: [
        { statement: 'assumed: 좌석 홀드는 5분 만료', source: 'assumed' },
        { statement: 'assumed: 결제는 모의 승인 처리', source: 'assumed' },
      ],
    });

    expect(card.mode).toBe('bounded');
    expect(card.round).toBe(1);
    expect(card.noFollowUpAllowed).toBe(true);
    expect(card.questions).toHaveLength(2);
    for (const q of card.questions) {
      expect([2, 3, 4]).toContain(q.options.length);
      expect(q.options.some((o) => o.id === q.recommendedOptionId)).toBe(true);
    }
    expect(card.assumptionsTitle).toBe('이렇게 가정했습니다');
    expect(card.assumptions.map((a) => a.statement)).toEqual([
      'assumed: 좌석 홀드는 5분 만료',
      'assumed: 결제는 모의 승인 처리',
    ]);
    expect(card.actions.acceptRecommendedLabel).toBe('전부 추천대로 진행');
    expect(card.actions.editAssumptionLabel).toBe('고치기');
  });

  test('one-line ticketing ask produces a single-round card with four policy questions (2-4 choices + default) and assumed list', () => {
    const ask = '콘서트 티케팅 웹앱 만들어줘';
    const extraQuestions = [
      ...defaultRfcForkQuestions(ask),
      {
        id: 'third-question-trimmed',
        prompt: '추가 질문',
        options: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        recommendedOptionId: 'a',
      },
    ];
    const card = buildBoundedInterviewCard({
      ask,
      assumptions: [
        { statement: 'assumed: 좌석 홀드는 5분 만료', source: 'assumed' },
        { statement: 'assumed: 결제는 모의 승인 처리', source: 'assumed' },
      ],
    });

    expect(card.mode).toBe('bounded');
    expect(card.round).toBe(1);
    expect(card.noFollowUpAllowed).toBe(true);
    expect(card.questions).toHaveLength(4);
    for (const q of card.questions) {
      expect([2, 3, 4]).toContain(q.options.length);
      expect(q.options.some((o) => o.id === q.recommendedOptionId)).toBe(true);
    }
    expect(card.assumptionsTitle).toBe('이렇게 가정했습니다');
    expect(card.assumptions.map((a) => a.statement)).toEqual([
      'assumed: 좌석 홀드는 5분 만료',
      'assumed: 결제는 모의 승인 처리',
    ]);
    expect(card.actions.acceptRecommendedLabel).toBe('전부 추천대로 진행');
    expect(card.actions.editAssumptionLabel).toBe('고치기');
  });

  test('one-line ticketing ask produces a single-round card with <=5 fork questions (2-4 choices + default) and assumed list', () => {
    const ask = '콘서트 티케팅 웹앱 만들어줘';
    const extraQuestions = [
      ...defaultRfcForkQuestions(ask),
      {
        id: 'third-question-trimmed',
        prompt: '추가 질문',
        options: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        recommendedOptionId: 'a',
      },
    ];
    const card = buildBoundedInterviewCard({
      ask,
      questions: extraQuestions,
      assumptions: [
        { statement: 'assumed: 좌석 홀드는 5분 만료', source: 'assumed' },
        { statement: 'assumed: 결제는 모의 승인 처리', source: 'assumed' },
      ],
    });

    expect(card.mode).toBe('bounded');
    expect(card.round).toBe(1);
    expect(card.noFollowUpAllowed).toBe(true);
    expect(card.questions).toHaveLength(5);
    for (const q of card.questions) {
      expect([2, 3, 4]).toContain(q.options.length);
      expect(q.options.some((o) => o.id === q.recommendedOptionId)).toBe(true);
    }
    expect(card.assumptionsTitle).toBe('이렇게 가정했습니다');
    expect(card.assumptions.map((a) => a.statement)).toEqual([
      'assumed: 좌석 홀드는 5분 만료',
      'assumed: 결제는 모의 승인 처리',
    ]);
    expect(card.actions.acceptRecommendedLabel).toBe('전부 추천대로 진행');
    expect(card.actions.editAssumptionLabel).toBe('고치기');
  });

  test('deep interview activates only when user explicitly asks (--deep or 자세히 물어봐)', () => {
    expect(detectInterviewMode('콘서트 티케팅 앱 만들어줘')).toBe('bounded');
    expect(detectInterviewMode('콘서트 티케팅 앱 만들어줘 --deep')).toBe('deep');
    expect(detectInterviewMode('티케팅 앱 자세히 물어봐 줘')).toBe('deep');
    expect(detectInterviewMode('build ticketing app', true)).toBe('deep');

    const card = buildBoundedInterviewCard({
      ask: '티케팅 앱 --deep',
      questions: [
        ...defaultRfcForkQuestions('티케팅 앱'),
        {
          id: 'payment-settlement',
          prompt: '정산 주기를 선택하세요',
          options: [
            { id: 'daily', label: '일 정산' },
            { id: 'weekly', label: '주 정산' },
          ],
          recommendedOptionId: 'daily',
        },
      ],
      assumptions: [{ statement: 'assumed: 한국어 UI', source: 'assumed' }],
    });
    expect(card.mode).toBe('deep');
    expect(card.questions).toHaveLength(5);
  });

  test('answering choices and editing one assumption seals user overrides + untouched defaults in SHA-256 with strictly 1 round', async () => {
    const ask = '콘서트 티케팅 웹앱';
    const card = buildBoundedInterviewCard({
      ask,
      assumptions: [
        { statement: 'assumed: 좌석 홀드 5분', source: 'assumed' },
        { statement: 'assumed: 모바일 반응형 지원', source: 'assumed' },
      ],
    });
    let askCalls = 0;
    const resolution = await runBoundedInterview({
      ask,
      card,
      askUser: async () => {
        askCalls += 1;
        return {
          kind: 'answered',
          selectedOptions: { audience: 'everyone' },
          editedAssumptions: { a1: '좌석 홀드 10분으로 변경' },
        };
      },
    });

    expect(askCalls).toBe(1);
    expect(resolution.roundsRun).toBe(1);
    expect(resolution.outcome).toBe('answered');
    expect(resolution.assumptionsSealSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(resolution.resolvedAssumptions.some((a) => a.source === 'user' && a.statement.includes('누구나'))).toBe(true);
    expect(resolution.resolvedAssumptions.some((a) => a.source === 'user' && a.statement === 'user: 좌석 홀드 10분으로 변경')).toBe(true);
    expect(resolution.resolvedAssumptions.some((a) => a.source === 'assumed' && a.statement === 'assumed: 모바일 반응형 지원')).toBe(true);
  });

  test('accept-recommended, skip, and timeout keep unattended execution running with deterministic SHA seals', async () => {
    const ask = '콘서트 티케팅 웹앱';
    const card = buildBoundedInterviewCard({
      ask,
      questions: questionSet(ask).questions,
      assumptions: [{ statement: 'assumed: 로컬 SQLite 사용', source: 'assumed' }],
    });

    const skipped = await runBoundedInterview({ ask, card, skip: true });
    expect(skipped.outcome).toBe('skip');
    expect(skipped.roundsRun).toBe(0);
    expect(skipped.assumptionsSealSha256).toMatch(/^[a-f0-9]{64}$/);

    const accepted = await runBoundedInterview({
      ask,
      card,
      askUser: async () => ({ kind: 'accept-recommended' }),
    });
    expect(accepted.outcome).toBe('accept-recommended');
    expect(accepted.roundsRun).toBe(1);
    expect(accepted.selections).toEqual({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' });
    expect(skipped.selections).toEqual({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' });
    const invalid = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'not-an-option', extra: 'ignored' } }) });
    expect(invalid.selections).toEqual({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' });
    expect(accepted.resolvedAssumptions.every((a) => a.source === 'assumed')).toBe(true);

    const fixtureWait = 25;
    const timedOut = await runBoundedInterview({
      ask,
      card,
      timeoutMs: fixtureWait,
      askUser: () => new Promise(() => { /* no user reply */ }),
    });
    expect(timedOut.outcome).toBe('timeout');
    expect(timedOut.roundsRun).toBe(1);
    expect(timedOut.selections).toEqual({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' });
    expect(timedOut.resolvedAssumptions).toEqual(accepted.resolvedAssumptions);
    expect(timedOut.assumptionsSealSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  test('source-planning graph runs bounded interview when wired and preserves existing flow when omitted', async () => {
    const graphPath = fileURLToPath(new URL('../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
    const tmpRoots: string[] = [];
    const makeRoot = () => {
      const dir = mkdtempSync(join(tmpdir(), 'bounded-interview-plan-'));
      tmpRoots.push(dir);
      return dir;
    };
    const diagrams: Record<string, string> = {
      context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
      dataModel: '```mermaid\nerDiagram\n TICKET {\n string id PK\n }\n```',
      sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST reserve\n API-->>Browser: Reserved\n```',
    };
    const testStrategy = [{ id: 'roundtrip', kind: 'api', target: 'Validate reserve round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }];
    const architecture = {
      testStrategyTitle: 'Test strategy',
      testStrategy,
      markdown: ARCHITECTURE_SECTIONS.map((key) => `## ${key}\nConcrete synthetic ${key}${diagrams[key] ? `\n${diagrams[key]}` : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'),
      sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map((key) => [key, `Concrete synthetic ${key}`])),
    };
    const roles = ['architecture', 'database', 'backend', 'frontend', 'test'];
    const plan = {
      plan: roles.map((role, index) => ({
        path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`,
        purpose: role,
        role,
        dependsOn: index ? ['ARCHITECTURE.md'] : [],
      })),
    };
    const callLLM = async (prompt: string) => {
      const payload = prompt.includes('Stage: assumptions.')
        ? { assumptions: [{ statement: 'assumed: 티켓 수량은 공연별 제한', source: 'assumed' }] }
        : prompt.includes('Stage: architecture.')
          ? architecture
          : plan;
      return { text: JSON.stringify(payload), provider: 'fixture', model: 'fixture-model' };
    };
    const parseNode = (value: unknown): { result?: Record<string, unknown> } => (
      typeof value === 'string' ? JSON.parse(value) : (value && typeof value === 'object' ? value as { result?: Record<string, unknown> } : {})
    );

    try {
      const seenCards: BoundedInterviewCard[] = [];
      const wiredRegistry = createSourcePlanningRegistry({
        callLLM,
        interview: {
          askUser: async (card) => {
            seenCards.push(card);
            return {
              kind: 'answered',
              selectedOptions: { audience: 'public' },
              editedAssumptions: { a1: '티켓 수량은 1인 최대 4매 제한' },
            };
          },
        },
      });
      const wiredState = await runGraph(graphPath, {
        input: { ask: '콘서트 티케팅 앱 만들어줘' },
        verifiedOwnerId: 'synthetic-owner',
        quiet: true,
        deps: { root: makeRoot(), capabilityProviders: wiredRegistry },
      });
      expect(wiredState.status).toBe('done');
      expect(seenCards).toHaveLength(1);
      expect(seenCards[0]!.questions).toHaveLength(4);
      const ruleSet = questionSet('콘서트 티케팅 앱 만들어줘');
      const legacyRegistry = createSourcePlanningRegistry({
        callLLM,
        interview: {
          questions: [...ruleSet.questions, ...ruleSet.conditional],
          askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'public', crowd: 'burst' }, editedAssumptions: { a1: '티켓 수량은 1인 최대 4매 제한' } }),
        },
      });
      const legacyState = await runGraph(graphPath, {
        input: { ask: '콘서트 티케팅 앱 만들어줘' },
        verifiedOwnerId: 'synthetic-owner',
        quiet: true,
        deps: { root: makeRoot(), capabilityProviders: legacyRegistry },
      });
      const wiredOutputs = Object.fromEntries(legacyState.nodes.map((n) => [n.nodeId, parseNode(n.output)]));
      const assumptionsResult = wiredOutputs.assumptions?.result ?? {};
      expect(assumptionsResult.interviewOutcome).toBe('answered');
      {
        const defaultsRegistry = createSourcePlanningRegistry({
          callLLM,
          interview: {
            questions: [...ruleSet.questions, ...ruleSet.conditional],
            askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'public' } }),
          },
        });
        const defaultsState = await runGraph(graphPath, {
          input: { ask: '콘서트 티케팅 앱 만들어줘' },
          verifiedOwnerId: 'synthetic-owner',
          quiet: true,
          deps: { root: makeRoot(), capabilityProviders: defaultsRegistry },
        });
        const defaultsOutputs = Object.fromEntries(defaultsState.nodes.map((n) => [n.nodeId, parseNode(n.output)]));
        const assumptionsResult = defaultsOutputs.assumptions?.result ?? {};
        expect(assumptionsResult.interviewSelections).toEqual({ audience: 'public', storage: 'records', money: 'no', availability: 'while-on', crowd: 'tens' });
      }
      expect(assumptionsResult.interviewSelections).toEqual({ audience: 'public', storage: 'records', money: 'no', availability: 'while-on', crowd: 'burst' });
      expect(assumptionsResult.assumptionsSealSha256).toMatch(/^[a-f0-9]{64}$/);
      const finalAssumptions = assumptionsResult.assumptions as Array<{ statement: string; source: string }>;
      expect(finalAssumptions.some((a) => a.source === 'user' && a.statement.includes('1인 최대 4매 제한'))).toBe(true);

      // Without an interview dependency, recommended answers keep unattended planning moving.
      const plainRegistry = createSourcePlanningRegistry({ callLLM });
      const plainState = await runGraph(graphPath, {
        input: { ask: '콘서트 티케팅 앱 만들어줘' },
        verifiedOwnerId: 'synthetic-owner',
        quiet: true,
        deps: { root: makeRoot(), capabilityProviders: plainRegistry },
      });
      expect(plainState.status).toBe('done');
      const plainOutputs = Object.fromEntries(plainState.nodes.map((n) => [n.nodeId, parseNode(n.output)]));
      expect(plainOutputs.assumptions?.result?.interviewOutcome).toBe('skip');
      expect(plainOutputs.assumptions?.result?.assumptions).toContainEqual(
        { statement: 'assumed: 티켓 수량은 공연별 제한', source: 'assumed' },
      );
      const toolResult = await runAppBuild('app_build_plan', { ask: 'Build a ticket app' },
        { surface: 'tui', verifiedOwner: { id: 'synthetic-owner', appSlug: 'ticket-app' } }, {
          dispatchGraph: async (_plugin, _id, file, args) => runGraph(file, {
            input: args, verifiedOwnerId: 'synthetic-owner', quiet: true,
            deps: { root: makeRoot(), capabilityProviders: createSourcePlanningRegistry({ callLLM }) },
          }),
        });
      expect(toolResult.status).toBe('planned');
      expect(toolResult.proposedInterviewCard?.assumptions.slice(0, 4).map(line => line.statement)).toEqual([
        'assumed: Form: service-file', 'assumed: Sign-in: link',
        'assumed: Database: file', 'assumed: Deployment location: a',
      ]);
      expect(toolResult.proposedInterviewCard?.assumptions.slice(0, 4).every(line => !!line.why && !!line.leaveWhen)).toBe(true);
      expect(toolResult.proposedInterviewCard?.assumptions[4]?.statement).toContain('Guess:');
    } finally {
      for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('legacy supplied conditional questions and current sheet choices resolve independently', async () => {
  const ask = 'Make a booking app';
  const rules = questionSet(ask);
  const legacy = buildBoundedInterviewCard({ ask, assumptions: [], questions: [...rules.questions, ...rules.conditional] });
  const current = buildBoundedInterviewCard({ ask, assumptions: [] });
  const legacyAnswer = await runBoundedInterview({ ask, card: legacy, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'public', crowd: 'burst' } }) });
  const currentAnswer = await runBoundedInterview({ ask, card: current, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } }) });
  expect(legacyAnswer.selections).toEqual({ audience: 'public', storage: 'records', money: 'no', availability: 'while-on', crowd: 'burst' });
  expect(currentAnswer.selections).toEqual({ audience: 'everyone', data: 'records', payments: 'no', availability: 'on', concurrency: 'surge' });
  const inactive = await runBoundedInterview({ ask, card: legacy, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'link', crowd: 'burst' } }) });
  expect(inactive.selections.crowd).toBeUndefined();
});

test('conditional concurrency is part of the same card and is resolved only for everyone', async () => {
  const ask = 'Make a booking app';
  const card = buildBoundedInterviewCard({ ask, assumptions: [] });
  expect(card.questions.map(q => q.id)).toEqual(['audience', 'data', 'payments', 'availability']);
  expect(card.conditionalQuestions?.map(q => [q.question.id, q.when])).toEqual([['concurrency', { audience: 'everyone' }]]);
  expect(card.conditionalQuestions?.[0]?.question.options.map(o => o.id)).toEqual(['dozens', 'thousands', 'surge']);
  let calls = 0;
  const selected = await runBoundedInterview({ ask, card, askUser: async () => { calls++; return { kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } }; } });
  expect(calls).toBe(1);
  expect(selected.selections.concurrency).toBe('surge');
  expect(selected.resolvedAssumptions.map(a => a.statement)).toContain('user: How many people will use it at once? -> A sudden surge');
  const recommended = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone' } }) });
  expect(recommended.resolvedAssumptions.map(a => a.statement)).toContain('assumed: How many people will use it at once? -> Dozens');
  const privateReply = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'self', concurrency: 'surge' } }) });
  expect(privateReply.resolvedAssumptions.some(a => a.statement.includes('at once'))).toBe(false);
});

test('interview answers feed the architecture rules without changing displayed choices', async () => {
  const ask = 'Make a booking app';
  const card = buildBoundedInterviewCard({ ask, assumptions: [] });
  const result = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } }) });
  expect(result.selections).toEqual({ audience: 'everyone', data: 'records', payments: 'no', availability: 'on', concurrency: 'surge' });
  const answers = ruleAnswers(result.selections);
  expect(answers).toEqual({ audience: 'public', storage: 'records', money: 'no', availability: 'while-on', crowd: 'burst' });
  expect(decideApp(answers, loadAppRules()).notice).toBeUndefined();
});

test('planning provider applies the sheet choices to the architecture ladder', async () => {
  const registry = createSourcePlanningRegistry({
    callLLM: async () => ({ text: JSON.stringify({ assumptions: [{ statement: 'assumed: Simple layout', source: 'assumed' }] }), provider: 'fixture', model: 'fixture' }),
  });
  const result = await registry.providers[0]!.invoke({
    graphId: 'app-build-plan', runId: 'fixture', nodeId: 'assumptions', verifiedOwnerId: 'fixture-owner',
    requires: 'source-planning.assumptions@1', input: { stage: 'assumptions' }, graphInput: { ask: 'Make a booking app' }, outputs: {},
    askPlanningQuestion: async () => ({ answers: { audience: 'Everyone', concurrency: 'A sudden surge', availability: 'Always' } }),
  });
  expect(result.ok).toBe(true);
  const value = result.result as { assumptions: Array<{ statement: string; source: string }>; interviewSelections: Record<string, string> };
  expect(value.interviewSelections.concurrency).toBe('surge');
  expect(value.assumptions.some(a => a.statement === 'assumed: Step c: The app must run while this computer is off.')).toBe(true);
  expect(value.assumptions.some(a => a.statement === 'user: Interview choice: How many people will use it at once? -> A sudden surge')).toBe(true);
  expect(value.assumptions.some(a => a.statement === 'assumed: Simple layout')).toBe(true);
});

test('explicit audience and payment answers retain the sheet vocabulary in the resolution', async () => {
  const ask = 'Make a booking app for everyone with no payments';
  const card = buildBoundedInterviewCard({ ask, assumptions: [] });
  const result = await runBoundedInterview({ ask, card, skip: true });
  expect(result.selections.audience).toBe('everyone');
  expect(result.selections.payments).toBe('no');
  expect(result.selections.money).toBeUndefined();
  expect(result.selections.concurrency).toBe('dozens');
});

test('a public-looking request does not reveal concurrency unless audience is explicitly everyone', () => {
  const card = buildBoundedInterviewCard({ ask: 'Make a public holiday booking app', assumptions: [] });
  expect(card.questions.map(q => q.id)).toEqual(['audience', 'data', 'payments', 'availability']);
  expect(card.conditionalQuestions?.map(q => q.question.id)).toEqual(['concurrency']);
  const explicit = buildBoundedInterviewCard({ ask: 'Make a booking app for everyone', assumptions: [] });
  expect(explicit.questions.map(q => q.id)).toEqual(['data', 'payments', 'availability', 'concurrency']);
  expect(explicit.assumptions.some(a => a.source === 'user' && a.statement === 'user: Everyone')).toBe(true);
});
