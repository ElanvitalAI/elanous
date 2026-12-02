import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../runner.js';
import {
  buildBoundedInterviewCard,
  defaultRfcForkQuestions,
  detectInterviewMode,
  runBoundedInterview,
  type BoundedInterviewCard,
} from './bounded-interview.js';
import { ARCHITECTURE_SECTIONS } from './contracts.js';
import { createSourcePlanningRegistry } from '../capability-providers/source-planning.js';

describe('APP-BUILD-INTERVIEW-BOUNDED', () => {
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
      questions: extraQuestions,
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
    expect(card.questions).toHaveLength(3);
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
          selectedOptions: { 'auth-scope': 'public-read' },
          editedAssumptions: { a1: '좌석 홀드 10분으로 변경' },
        };
      },
    });

    expect(askCalls).toBe(1);
    expect(resolution.roundsRun).toBe(1);
    expect(resolution.outcome).toBe('answered');
    expect(resolution.assumptionsSealSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(resolution.resolvedAssumptions.some((a) => a.source === 'user' && a.statement.includes('공개 조회 + 관리자 로그인'))).toBe(true);
    expect(resolution.resolvedAssumptions.some((a) => a.source === 'user' && a.statement === 'user: 좌석 홀드 10분으로 변경')).toBe(true);
    expect(resolution.resolvedAssumptions.some((a) => a.source === 'assumed' && a.statement === 'assumed: 모바일 반응형 지원')).toBe(true);
  });

  test('accept-recommended, skip, and timeout keep unattended execution running with deterministic SHA seals', async () => {
    const ask = '콘서트 티케팅 웹앱';
    const card = buildBoundedInterviewCard({
      ask,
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
      expect(seenCards[0]!.questions).toHaveLength(2);
      const wiredOutputs = Object.fromEntries(wiredState.nodes.map((n) => [n.nodeId, parseNode(n.output)]));
      const assumptionsResult = wiredOutputs.assumptions?.result ?? {};
      expect(assumptionsResult.interviewOutcome).toBe('answered');
      expect(assumptionsResult.assumptionsSealSha256).toMatch(/^[a-f0-9]{64}$/);
      const finalAssumptions = assumptionsResult.assumptions as Array<{ statement: string; source: string }>;
      expect(finalAssumptions.some((a) => a.source === 'user' && a.statement.includes('1인 최대 4매 제한'))).toBe(true);

      // Omitting interview dep preserves the exact existing unattended planning output (0 regression).
      const plainRegistry = createSourcePlanningRegistry({ callLLM });
      const plainState = await runGraph(graphPath, {
        input: { ask: '콘서트 티케팅 앱 만들어줘' },
        verifiedOwnerId: 'synthetic-owner',
        quiet: true,
        deps: { root: makeRoot(), capabilityProviders: plainRegistry },
      });
      expect(plainState.status).toBe('done');
      const plainOutputs = Object.fromEntries(plainState.nodes.map((n) => [n.nodeId, parseNode(n.output)]));
      expect(plainOutputs.assumptions?.result?.interviewOutcome).toBeUndefined();
      expect(plainOutputs.assumptions?.result?.assumptions).toEqual([
        { statement: 'assumed: 티켓 수량은 공연별 제한', source: 'assumed' },
      ]);
    } finally {
      for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
    }
  });
});
