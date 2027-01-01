// ELAN-ASK-RUN-BD7C27E7-A723-4BB7-8D11-6280EE4F1C95-REST-OPEN: verify that all pieces of ELAN-ASK-RUN-BD7C27E7-A723-4BB7-8D11-6280EE4F1C95
// (including live subscription dispatch that was open after #63188 and landed in #63155) work end-to-end through the shipped entry.
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { stringify } from 'yaml';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { subscriptionPorts, type SubscriptionDeps } from '../../../cli/fleet-union-compare.js';
import type { LLMMessage, LLMOpts } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const RUBRIC_POINT = 'The container holds at most four coins';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-ASK-RUN-BD7C27E7-A723-4BB7-8D11-6280EE4F1C95-REST-OPEN',
    title: 'ELAN-ASK-RUN-BD7C27E7-A723-4BB7-8D11-6280EE4F1C95-REST-OPEN: the open pieces, as one list',
    async run(ctx) {
      const questionFile = join(ctx.universeRoot, 'question.yaml');
      const writeQuestion = (needsTools?: string[]) => {
        writeFileSync(questionFile, stringify({
          question: 'How many coins fit in the container?',
          facts: 'The container has a strict maximum capacity of 4 coins.',
          points: [RUBRIC_POINT],
          way: {
            apiVersion: 'elanous/v1',
            kind: 'Union',
            metadata: { name: 'rest-open-trial' },
            spec: {
              goal: 'Reason about the container capacity.',
              bodies: {
                reader: {
                  needs: {
                    verbs: ['research'],
                    ...(needsTools ? { tools: needsTools } : {}),
                  },
                },
              },
              topology: { pattern: 'sequential', stages: [{ name: 'reason', body: 'reader' }] },
              budgets: { wall: '1m', gbHours: 1, members: 1, pace: { maxShare: 1 } },
              failure: { retry: 0, ladderUp: 0 },
            },
          },
        }));
      };

      type Account = Awaited<ReturnType<SubscriptionDeps['accounts']>>[number];
      type Stream = NonNullable<Awaited<ReturnType<SubscriptionDeps['stream']>>>;
      const makeAccount = (name: string, overrides: Partial<Account> = {}): Account => ({
        name,
        usedPercent: undefined,
        reached: undefined,
        unhealthy: false,
        capPercent: 95,
        mayPay: false,
        ...overrides,
      }) as Account;

      const runCompare = async (accounts: Account[], declaredMap: Record<string, { credits?: unknown; capPercent?: number | null }>, resolvedOverride = '') => {
        const calls: { account: string; subscriptionOnly: unknown; requireNamedSubscription: unknown; prompt: string }[] = [];
        let printed: any;
        const deps: SubscriptionDeps = {
          accounts: async () => accounts,
          declared: async name => declaredMap[name],
          credential: async name => ({ provider: 'openai-codex', authMode: 'chatgpt', tokens: { accessToken: name } }) as never,
          stream: async () => async function* (messages: LLMMessage[] & Parameters<Stream>[0], opts?: LLMOpts & Parameters<Stream>[1]) {
            const cred = await opts!.subscriptionCredential!();
            const prompt = String(messages[0]!.content);
            const isJudge = prompt.includes(RUBRIC_POINT);
            opts!.onResolvedAccount!(resolvedOverride || cred!.account);
            calls.push({
              account: cred!.state.tokens.accessToken,
              subscriptionOnly: opts!.subscriptionOnly,
              requireNamedSubscription: opts!.requireNamedSubscription,
              prompt,
            });
            const [first = '', second = ''] = prompt.split('First answer: ')[1]?.split('\nSecond answer: ') ?? [];
            const grade = (answer: string) => ({
              pointsFound: 1,
              falseClaims: answer.includes('It is silver.') ? [{ sentence: 'It is silver.', reason: 'not in facts' }] : [],
            });
            yield {
              type: 'text',
              delta: isJudge
                ? `\`\`\`json\n${JSON.stringify({ first: grade(first), second: grade(second), sentence: 'One answer added an unsupported claim.' })}\n\`\`\``
                : calls.length === 1 || prompt.includes('findings')
                  ? 'It holds at most 4 coins.'
                  : 'It holds at most 4 coins. It is silver.',
            };
            yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 6 } } as never;
          } as never,
        };

        const fleet = new Command('fleet');
        rmSync(`${questionFile}.six-ways-compare.jsonl`, { force: true });
        registerFleetUnion(fleet, {
          root: () => ctx.universeRoot,
          execute: (async () => { throw new Error('unexpected execute call'); }) as never,
          print: value => { printed = value; },
          compare: { ...subscriptionPorts(deps), random: () => (ctx.seed % 2 ? 0.1 : 0.9) },
        });
        await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', questionFile]);
        const jsonlRows = readFileSync(`${questionFile}.six-ways-compare.jsonl`, 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line));
        assert.deepEqual(jsonlRows, [printed], 'printed row must match appended jsonl row');
        return { row: printed, calls };
      };

      // C1 + U1: live subscription dispatch selects the eligible named non-paying account and runs one trial
      writeQuestion();
      const measured = await runCompare(
        [
          makeAccount('default'),
          makeAccount('paid', { mayPay: true }),
          makeAccount('unhealthy', { unhealthy: true }),
          makeAccount('full', { usedPercent: 96 }),
          makeAccount('eligible', { usedPercent: 15 }),
        ],
        {
          default: { credits: false, capPercent: 95 },
          paid: { credits: false, capPercent: 95 },
          unhealthy: { credits: false, capPercent: 95 },
          full: { credits: false, capPercent: 95 },
          eligible: { credits: false, capPercent: 95 },
        },
      );
      assert.equal(measured.row.schema, 'six-ways-compare@1');
      assert.equal(measured.row.status, 'measured');
      assert.equal(measured.row.verdict?.result, 'better');
      assert.deepEqual(measured.row.way.subscriptions, ['openai-codex:eligible']);
      assert.equal(measured.row.way.waitingMinutes, 'not known');
      assert.equal(measured.row.alone.falseClaims.length, 1);
      assert.ok(measured.calls.length >= 3);
      assert.ok(measured.calls.every(c => c.account === 'eligible' && c.subscriptionOnly === true && c.requireNamedSubscription === true));
      // E1: rubric stays out of member prompts and only appears in the judge prompt
      assert.equal(measured.calls.filter(c => c.prompt.includes(RUBRIC_POINT)).length, 1);

      // E1: unavailable subscription refuses to measure and declares no winner
      const unavailable = await runCompare([makeAccount('default')], { default: { credits: false, capPercent: 95 } });
      assert.equal(unavailable.row.status, 'not measured');
      assert.equal(unavailable.row.verdict, null);
      assert.equal(unavailable.calls.length, 0);

      // E1 + U1: mismatched resolved subscription fails closed without declaring a winner
      const mismatched = await runCompare([makeAccount('eligible')], { eligible: { credits: false, capPercent: 95 } }, 'wrong-account');
      assert.equal(mismatched.row.status, 'unfinished');
      assert.equal(mismatched.row.verdict, null);
      assert.equal(mismatched.calls.length, 0);

      // U1: way requesting unsupported tools is refused cleanly
      writeQuestion(['bash']);
      const unsupported = await runCompare([makeAccount('eligible')], { eligible: { credits: false, capPercent: 95 } });
      assert.equal(unsupported.row.status, 'not measured');
      assert.equal(unsupported.row.reason, 'the way asks for tools, a computer or a brain that this comparison cannot give');
      assert.equal(unsupported.calls.length, 0);

      ctx.recorder.event('rest-open-verified', {
        measuredStatus: measured.row.status,
        verdict: measured.row.verdict?.result,
        unavailableStatus: unavailable.row.status,
        mismatchedStatus: mismatched.row.status,
        unsupportedStatus: unsupported.row.status,
      });
      return { ok: true as const };
    },
  },
];
