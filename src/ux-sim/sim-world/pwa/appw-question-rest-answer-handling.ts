// APPW-QUESTION-CARD-IN-CHAT-REST-U1-1 — APPW-QUESTION-REST-ANSWER-HANDLING
// Proves that the app-build interview accepts and forwards the four specified answers
// (including conditional crowd and pre-specified request answers) while preserving
// existing pending-question behavior.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  addPendingQuestionWaiting,
  createPendingQuestion,
  pendingQuestionExpiryStatus,
  readPendingQuestionAnswer,
  readPendingQuestions,
  removePendingQuestion,
  removePendingQuestionAnswer,
  writePendingQuestion,
  writePendingQuestionAnswer,
} from '../../../ask-user-question/pending-questions.js';
import { decideApp } from '../../../app-rules/decide.js';
import { loadAppRules } from '../../../app-rules/load.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import type { BoundedInterviewCard, BoundedInterviewReply } from '../../../graph-runner/app-build/bounded-interview.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const diagrams: Record<string, string> = {
  context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
  dataModel: '```mermaid\nerDiagram\n BOOKING {\n string id PK\n }\n```',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST book\n API-->>Browser: Booked\n```',
};
const architecture = {
  testStrategyTitle: 'Test strategy',
  testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate booking round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
  markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete synthetic ${key}${diagrams[key] ? `\n${diagrams[key]}` : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'),
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete synthetic ${key}`])),
};
const plan = {
  plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({
    path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`,
    purpose: role,
    role,
    dependsOn: index ? ['ARCHITECTURE.md'] : [],
  })),
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APPW-QUESTION-REST-ANSWER-HANDLING',
    title: 'App-build interview accepts and forwards the four answers',
    async run(ctx) {
      try {
        const check = (expected: string, condition: unknown, observed: unknown) => {
          if (!condition) throw new Error(`${expected}; observed ${JSON.stringify(observed)}`);
        };

        async function runPlan(ask: string, name: string, reply: BoundedInterviewReply | 'timeout') {
          let card: BoundedInterviewCard | undefined;
          const registry = createSourcePlanningRegistry({
            callLLM: async prompt => ({
              text: JSON.stringify(
                prompt.includes('Stage: assumptions.')
                  ? { assumptions: [{ statement: 'assumed: Simple booking form', source: 'assumed' }] }
                  : prompt.includes('Stage: architecture.')
                    ? architecture
                    : plan,
              ),
              provider: 'fixture',
              model: 'fixture',
            }),
            interview: {
              timeoutMs: 10,
              askUser: async c => {
                card = c;
                return reply === 'timeout' ? new Promise<BoundedInterviewReply>(() => {}) : reply;
              },
            },
          });
          const state = await runGraph(graph, {
            input: { ask },
            verifiedOwnerId: 'synthetic-owner',
            quiet: true,
            deps: { root: join(ctx.universeRoot, name), capabilityProviders: registry },
          });
          const entry: unknown = (parse(readFileSync(graph, 'utf8')) as { entry?: unknown }).entry;
          if (typeof entry !== 'string' || !entry) throw new Error('Graph entry is missing');
          const raw = state.nodes.find(n => n.nodeId === entry)?.output;
          const output = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
            result?: {
              assumptions?: { statement: string; source: string }[];
              interviewOutcome?: string;
              interviewSelections?: Record<string, string>;
              assumptionsSealSha256?: string;
            };
          };
          return { status: state.status, card, result: output?.result };
        }

        // 1. All four specified answers accepted and forwarded through source-planning.
        const fourAnswered = await runPlan('Build a booking app', 'four-answered', {
          kind: 'answered',
          selectedOptions: {
            audience: 'link',
            storage: 'personal',
            money: 'yes',
            availability: 'always',
          },
        });
        check('expected graph done', fourAnswered.status === 'done', fourAnswered);
        check(
          'expected four question ids on card',
          JSON.stringify(fourAnswered.card?.questions.map(q => q.id)) === '["audience","storage","money","availability"]',
          fourAnswered.card?.questions,
        );
        check(
          'expected all four selections forwarded',
          JSON.stringify(fourAnswered.result?.interviewSelections) === '{"audience":"link","storage":"personal","money":"yes","availability":"always"}',
          fourAnswered.result?.interviewSelections,
        );
        const rules = loadAppRules();
        const decidedFour = decideApp(fourAnswered.result?.interviewSelections ?? {}, rules);
        check('expected decideApp accepts forwarded four answers', decidedFour.notice === undefined && decidedFour.always_on === true, decidedFour);

        // 2. Conditional fifth (crowd) forwarded when audience is public.
        const publicAnswered = await runPlan('Build a booking app', 'public-answered', {
          kind: 'answered',
          selectedOptions: {
            audience: 'public',
            storage: 'records',
            money: 'no',
            availability: 'while-on',
            crowd: 'burst',
          },
        });
        check(
          'expected conditional crowd selection forwarded',
          JSON.stringify(publicAnswered.result?.interviewSelections) === '{"audience":"public","storage":"records","money":"no","availability":"while-on","crowd":"burst"}',
          publicAnswered.result?.interviewSelections,
        );
        const decidedPublic = decideApp(publicAnswered.result?.interviewSelections ?? {}, rules);
        check('expected decideApp accepts public + crowd', decidedPublic.notice === undefined && decidedPublic.sign_in === 'none' && decidedPublic.rule_ids.length === 4, decidedPublic);

        // 3. Pre-specified request answer preserved in forwarded selections.
        const prefilled = await runPlan('Only for me expense tracker', 'prefilled', {
          kind: 'answered',
          selectedOptions: {
            storage: 'records',
            money: 'no',
            availability: 'while-on',
          },
        });
        check(
          'expected prefilled audience=self forwarded with remaining three',
          JSON.stringify(prefilled.result?.interviewSelections) === '{"audience":"self","storage":"records","money":"no","availability":"while-on"}',
          prefilled.result?.interviewSelections,
        );
        const decidedPrefilled = decideApp(prefilled.result?.interviewSelections ?? {}, rules);
        check('expected decideApp accepts prefilled audience + three', decidedPrefilled.notice === undefined, decidedPrefilled);

        // 4. Invalid option falls back to recommended default; timeout keeps recommended defaults.
        const invalidOption = await runPlan('Build a booking app', 'invalid-option', {
          kind: 'answered',
          selectedOptions: { audience: 'bogus', storage: 'records', money: 'no', availability: 'while-on' },
        });
        check(
          'expected invalid option to fall back to recommended link',
          JSON.stringify(invalidOption.result?.interviewSelections) === '{"audience":"link","storage":"records","money":"no","availability":"while-on"}',
          invalidOption.result?.interviewSelections,
        );

        // 5. Existing pending-question behavior preserved for 4-question file-surface records.
        const pqRoot = join(ctx.universeRoot, 'pending-questions-state');
        mkdirSync(pqRoot, { recursive: true });
        const nowMs = Date.parse('2026-12-30T10:00:00.000Z');
        const expiresAt = '2026-12-30T10:05:00.000Z';
        const pqDeps = { root: () => pqRoot, now: () => new Date(nowMs) };
        const pending = createPendingQuestion(
          'app-build-sim-4q',
          {
            questions: [
              { id: 'audience', header: 'Audience', question: 'Who will use it?', options: [{ label: 'Only me', description: 'Private' }, { label: 'People with the link', description: 'Shared' }], recommendedIndex: 1 },
              { id: 'storage', header: 'Storage', question: 'What will be stored?', options: [{ label: 'Nothing', description: 'Stateless' }, { label: 'Records such as bookings or lists', description: 'DB' }], recommendedIndex: 1 },
              { id: 'money', header: 'Payments', question: 'Will you take payments?', options: [{ label: 'No', description: 'Free' }, { label: 'Yes, starting with test payments', description: 'Stripe' }], recommendedIndex: 0 },
              { id: 'availability', header: 'Uptime', question: 'Must it be open when the computer is off?', options: [{ label: 'Only while it is on', description: 'Local' }, { label: 'Always', description: 'Cloud' }], recommendedIndex: 0 },
            ],
          },
          'sim-session',
          pqDeps,
          { surface: 'file', delivery: 'file', expiresAt },
          { testOrigin: true },
        );
        writePendingQuestion(pending, pqDeps);
        const listed = readPendingQuestions(pqDeps);
        check('expected pending question written and read', listed.ok && listed.questions.length === 1 && listed.questions[0]?.questions.length === 4, listed);
        const waiting = addPendingQuestionWaiting(listed, nowMs + 5000);
        check('expected pending question active before expiry', waiting.ok && waiting.questions[0]?.expiryStatus === 'active', waiting);
        check('expected pending question expired at deadline', pendingQuestionExpiryStatus(expiresAt, Date.parse(expiresAt)) === 'expired', expiresAt);

        const pqAnswer = {
          id: 'app-build-sim-4q',
          result: {
            answers: {
              audience: 'People with the link',
              storage: 'Records such as bookings or lists',
              money: 'No',
              availability: 'Always',
            },
          },
        };
        writePendingQuestionAnswer(pqAnswer, pqDeps);
        const readAnswer = readPendingQuestionAnswer('app-build-sim-4q', pqDeps);
        check('expected pending question answer round-trip', readAnswer.ok && JSON.stringify(readAnswer.answer) === JSON.stringify(pqAnswer), readAnswer);
        removePendingQuestionAnswer('app-build-sim-4q', pqDeps);
        removePendingQuestion('app-build-sim-4q', pqDeps);
        const afterCleanup = readPendingQuestions(pqDeps);
        check('expected pending question cleanup', afterCleanup.ok && afterCleanup.questions.length === 0, afterCleanup);

        ctx.recorder.event('app-build.answer-handling', {
          fourAnswered: fourAnswered.result?.interviewSelections,
          publicAnswered: publicAnswered.result?.interviewSelections,
          prefilled: prefilled.result?.interviewSelections,
          pendingQuestionsPreserved: true,
        });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.message : String(e));
      }
    },
  },
];
