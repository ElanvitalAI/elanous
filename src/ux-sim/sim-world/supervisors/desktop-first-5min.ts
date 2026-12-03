// SIM-WORLD supervisors · DESKTOP-FIRST-5MIN (0.4.4 P0 · PLAN-DESKTOP-DEC-FEB-1203 §1):
// The zero-base first-5-minutes ladder: install -> subscription connect (claude|google|codex,
// whichever is present) -> open folder -> "이 폴더에서 무엇을 할까요" first prompt -> first result.
// Verifies, per seed 1..5 on both engines:
//   1) the happy-path scenario record advances all five stages in order with per-stage events
//      and the verdict PASSes inside the 5-minute budget;
//   2) the wrong-provider / unauthenticated / unentitled / refused-folder / wrong-prompt-wording /
//      empty-answer / over-budget-resident-memory scenario records all fail closed (no stage
//      advances past the violation, run() stops at the first failure);
//   3) the 16GB-scene resident memory ceiling (shell + 1 eln <= 500MB) gates the ladder PASS.
import {
  createFirstFiveMinutesLadder,
  FIRST_FIVE_MINUTES_FIRST_PROMPT,
  FIRST_FIVE_MINUTES_MEMORY_BUDGET_MB,
  type FirstFiveMinutesStage,
} from '../../../../apps/desktop/src/first-five-minutes.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const PROVIDERS = ['claude', 'google', 'codex'] as const;

interface HappyRecord {
  readonly kind: 'happy';
  readonly provider: string;
  readonly residentMb: number;
}

interface FailRecord {
  readonly kind: 'fail';
  readonly label: string;
  readonly steps: readonly unknown[];
}

function happySteps(provider: string, residentMb: number): readonly unknown[] {
  return [
    { provider, authOk: true, hasEntitlement: true },
    { normalizedPath: '/Users/newbie/first-project', daemonOk: true },
    { promptText: FIRST_FIVE_MINUTES_FIRST_PROMPT },
    { answerText: '가장 먼저 이 폴더의 내용을 정리하는 것을 제안합니다.', residentMb },
  ];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-DESKTOP-FIRST-5MIN',
    title: 'DESKTOP-FIRST-5MIN: zero-base ladder advances install -> subscription -> folder -> first prompt -> first result with fail-closed rejections and the 16GB-scene 500MB memory ceiling',
    async run(ctx) {
      const happy: HappyRecord[] = [
        { kind: 'happy', provider: PROVIDERS[(ctx.seed - 1) % PROVIDERS.length]!, residentMb: 460 },
        { kind: 'happy', provider: PROVIDERS[ctx.seed % PROVIDERS.length]!, residentMb: 498 },
      ];
      const failRecords: FailRecord[] = [
        {
          kind: 'fail',
          label: 'wrong-provider',
          steps: [{ provider: 'openrouter', authOk: true, hasEntitlement: true }],
        },
        {
          kind: 'fail',
          label: 'unauthenticated',
          steps: [{ provider: 'claude', authOk: false, hasEntitlement: true }],
        },
        {
          kind: 'fail',
          label: 'unentitled',
          steps: [{ provider: 'google', authOk: true, hasEntitlement: false }],
        },
        {
          kind: 'fail',
          label: 'refused-folder',
          steps: [
            { provider: 'codex', authOk: true, hasEntitlement: true },
            { normalizedPath: null, daemonOk: true },
          ],
        },
        {
          kind: 'fail',
          label: 'wrong-prompt-wording',
          steps: [
            { provider: 'claude', authOk: true, hasEntitlement: true },
            { normalizedPath: '/Users/newbie/second-project', daemonOk: true },
            { promptText: '이 폴더로 뭘 할까요?' },
          ],
        },
        {
          kind: 'fail',
          label: 'empty-answer',
          steps: [
            { provider: 'google', authOk: true, hasEntitlement: true },
            { normalizedPath: '/Users/newbie/third-project', daemonOk: true },
            { promptText: FIRST_FIVE_MINUTES_FIRST_PROMPT },
            { answerText: '   ', residentMb: 300 },
          ],
        },
        {
          kind: 'fail',
          label: 'over-budget-memory',
          steps: [
            { provider: 'codex', authOk: true, hasEntitlement: true },
            { normalizedPath: '/Users/newbie/fourth-project', daemonOk: true },
            { promptText: FIRST_FIVE_MINUTES_FIRST_PROMPT },
            { answerText: '정상 응답입니다.', residentMb: FIRST_FIVE_MINUTES_MEMORY_BUDGET_MB + 1 + (ctx.seed - 1) },
          ],
        },
      ];

      // 1. Happy path: every zero-base record walks all five stages in order and verdicts PASS.
      for (const record of happy) {
        const ladder = createFirstFiveMinutesLadder();
        const run = ladder.run(happySteps(record.provider, record.residentMb));
        if (!run.ok) return fail('happy-run-failed', `seed ${ctx.seed} provider ${record.provider}: ${run.reason ?? '(no reason)'}`);
        if (ladder.state.stage !== 'first-result') {
          return fail('happy-stage', `seed ${ctx.seed} provider ${record.provider}: stage=${ladder.state.stage}`);
        }
        const expectedStages: readonly FirstFiveMinutesStage[] = [
          'subscription-connected',
          'folder-opened',
          'first-prompt',
          'first-result',
        ];
        if (JSON.stringify(ladder.state.events.map((e) => e.stage)) !== JSON.stringify(expectedStages)) {
          return fail('happy-events', `seed ${ctx.seed}: events=${JSON.stringify(ladder.state.events.map((e) => e.stage))}`);
        }
        const verdict = ladder.verdict();
        if (!verdict.ok) return fail('happy-verdict', `seed ${ctx.seed} provider ${record.provider}: ${verdict.reason ?? '(no reason)'}`);
      }

      // 2. Fail-closed: each violation stops the ladder at the first failing step.
      for (const record of failRecords) {
        const ladder = createFirstFiveMinutesLadder();
        const run = ladder.run(record.steps);
        if (run.ok) return fail('fail-open', `seed ${ctx.seed} ${record.label}: expected rejection, got ok`);
        const expectedStageIndex = record.steps.length - 1;
        const stages = ['install-ok', 'subscription-connected', 'folder-opened', 'first-prompt', 'first-result'] as const;
        const expectedStage = stages[expectedStageIndex]!;
        if (ladder.state.stage !== expectedStage) {
          return fail(
            'fail-stage-advanced',
            `seed ${ctx.seed} ${record.label}: stage=${ladder.state.stage} expected=${expectedStage} reason=${run.reason ?? '(none)'}`,
          );
        }
        if (ladder.verdict().ok) {
          return fail('fail-verdict-passed', `seed ${ctx.seed} ${record.label}: verdict must not pass`);
        }
      }

      // 3. Memory ceiling: exactly-budget resident memory still passes, over-budget never does.
      const atCeiling = createFirstFiveMinutesLadder();
      const atRun = atCeiling.run(happySteps('claude', FIRST_FIVE_MINUTES_MEMORY_BUDGET_MB));
      const atVerdict = atCeiling.verdict();
      if (!atRun.ok || !atVerdict.ok) {
        const reason = atRun.reason ?? (atVerdict.ok ? 'verdict' : atVerdict.reason);
        return fail('memory-at-ceiling', `seed ${ctx.seed}: at-budget ladder must pass (${reason})`);
      }

      ctx.recorder.event('sup:desktop-first-5min', {
        seed: ctx.seed,
        happyRuns: happy.length,
        failClosed: failRecords.length,
        memoryBudgetMb: FIRST_FIVE_MINUTES_MEMORY_BUDGET_MB,
      });
      return { ok: true };
    },
  },
];
