// 칸: FU-MAIN-060D8E27BF834202E99C · SCENE-AUTHOR-AFEE8B8BA04AEE22F2DE8D41
// GOAL-FU-MAIN-060D8E27BF834202E99C-PROOF — runDevPipeline does not emit lineage-threshold-needs-human when only one OPEN PR exists.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { runDevPipeline } from '../../../self-dev/dev-pipeline.js';
import type { SelfImplementResult, SelfImplementSeams } from '../../../self-implement/orchestrator.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL_ID = '4a92772c23611b64';
const EXPECTED_SINGLE_BASE = 'self-impl/first-run';
const EXPECTED_SINGLE_EVIDENCE = `GoalId ${GOAL_ID}; candidates=1; excluded-by-state=0; OPEN PR #6944`;
const EXPECTED_MULTI_BASE = 'self-impl/newest-open';

const GOAL_BODY = [
  'Rework goal',
  `- GoalId: ${GOAL_ID}`,
  '',
  '## PROBLEM',
  'problem',
  '',
  '## WHAT TO BUILD',
  'build',
  '',
  '## ACCEPTANCE CRITERIA',
  'criteria',
  '',
  '## REQUIRED EVIDENCE',
  '- [launch] child launch proof',
  '',
  '## TRACED PATHS',
  'paths',
  '',
  '## SCOPE BOUNDARY',
  'boundary',
  '',
  '## 답하지 못하는 것',
  'limits',
  '',
  '## 불변식',
  'keep',
  '',
  '## 판정 신호',
  'signals',
  '',
  '## CONTRACT',
  '```yaml',
  'contract: goal-contract@1',
  'sim: {device: supervisors, status: exists}',
  'core:',
  '  - id: C1',
  '    claim: Dispatch the goal',
  '    security4: none',
  '    proof: {kind: sim, ref: supervisors/GOAL-FU-MAIN-060D8E27BF834202E99C-PROOF, status: new}',
  'edges:',
  '  - id: E1',
  '    case: Empty input',
  '    expect: pinned',
  '    proof: {kind: sim, ref: supervisors/GOAL-FU-MAIN-060D8E27BF834202E99C-PROOF, status: new}',
  'universe:',
  '  - id: U1',
  '    universe: test',
  '    event: Dispatch the goal',
  '    proof: {kind: sim, ref: supervisors/GOAL-FU-MAIN-060D8E27BF834202E99C-PROOF, status: new}',
  '```',
].join('\n');

type CapturedEvent = { category: string; event: string; data: Record<string, unknown> };

async function runWithSyntheticGh(
  goalFile: string,
  runGh: (args: string[]) => string,
) {
  const events: CapturedEvent[] = [];
  const announcements: string[] = [];
  const originalDebugLog = debug.log;
  const originalConsoleLog = console.log;
  (debug as { log: typeof debug.log }).log = ((category, event, data) => {
    events.push({ category, event, data: (data ?? {}) as Record<string, unknown> });
  }) as typeof debug.log;
  console.log = ((message: unknown) => {
    announcements.push(String(message));
  }) as typeof console.log;
  try {
    const result = await runDevPipeline(
      { input: { file: goalFile }, humanReadableOutput: true },
      {
        readFile: (path) => readFileSync(path, 'utf8'),
        runGh,
        buildSelfImplementSeams: () => ({} as SelfImplementSeams),
        runSelfImplement: async () => ({ ok: true } as SelfImplementResult),
      },
    );
    const selection = events.find((entry) => entry.category === 'dev-pipeline' && entry.event === 'base-selection')?.data;
    const lineage = events.filter((entry) => entry.category === 'dev-pipeline' && entry.event === 'lineage-threshold-needs-human');
    return { plan: result.plan, selection, lineage, announcements };
  } finally {
    (debug as { log: typeof debug.log }).log = originalDebugLog;
    console.log = originalConsoleLog;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-060D8E27BF834202E99C-PROOF',
    title: 'runDevPipeline does not emit lineage-threshold-needs-human when only one OPEN PR exists',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'dev-pipeline-proof');
      mkdirSync(dir, { recursive: true });
      const goalFile = join(dir, 'rework.txt');
      writeFileSync(goalFile, GOAL_BODY, 'utf8');

      const singleGh = (args: string[]) => (args[1] === 'list'
        ? '[{"number":6944,"updatedAt":"2026-08-04T01:00:00Z","state":"OPEN"}]'
        : '{"headRefName":"self-impl/first-run"}');
      const multiGh = (args: string[]) => (args[1] === 'list'
        ? '[{"number":7001,"updatedAt":"2026-08-04T01:00:00Z","state":"OPEN"},{"number":7005,"updatedAt":"2026-08-04T05:00:00Z","state":"OPEN"}]'
        : '{"headRefName":"self-impl/newest-open"}');

      const first = await runWithSyntheticGh(goalFile, singleGh);
      const second = await runWithSyntheticGh(goalFile, singleGh);
      const atThreshold = await runWithSyntheticGh(goalFile, multiGh);

      const singleOk = (
        first.plan.base === EXPECTED_SINGLE_BASE
        && first.plan.baseSelection?.rule === 'single-pr'
        && first.plan.baseSelection?.evidence === EXPECTED_SINGLE_EVIDENCE
        && first.selection?.goalId === GOAL_ID
        && first.selection?.base === EXPECTED_SINGLE_BASE
        && first.selection?.rule === 'single-pr'
        && first.selection?.evidence === EXPECTED_SINGLE_EVIDENCE
        && first.lineage.length === 0
        && !first.announcements.some((line) => line.includes('lineage-threshold-needs-human'))
      );

      const repeatedOk = (
        second.plan.base === EXPECTED_SINGLE_BASE
        && second.plan.baseSelection?.rule === 'single-pr'
        && second.lineage.length === 0
        && !second.announcements.some((line) => line.includes('lineage-threshold-needs-human'))
      );

      const thresholdOk = (
        atThreshold.plan.base === EXPECTED_MULTI_BASE
        && atThreshold.plan.baseSelection?.rule === 'latest-pr'
        && atThreshold.lineage.length === 1
        && atThreshold.lineage[0]?.data?.openCount === 2
        && atThreshold.lineage[0]?.data?.threshold === 2
        && Array.isArray(atThreshold.lineage[0]?.data?.prNumbers)
        && (atThreshold.lineage[0]?.data?.prNumbers as number[]).join(',') === '7001,7005'
        && atThreshold.announcements.some((line) => line.includes('lineage-threshold-needs-human') && line.includes('#7001') && line.includes('#7005'))
      );

      ctx.recorder.event('lineage-threshold-proof', {
        single: {
          base: first.plan.base,
          baseSelection: first.plan.baseSelection,
          selection: first.selection,
          lineageCount: first.lineage.length,
          announcedLineage: first.announcements.some((line) => line.includes('lineage-threshold-needs-human')),
        },
        repeated: {
          base: second.plan.base,
          lineageCount: second.lineage.length,
        },
        atThreshold: {
          base: atThreshold.plan.base,
          baseSelection: atThreshold.plan.baseSelection,
          lineageCount: atThreshold.lineage.length,
          lineageData: atThreshold.lineage[0]?.data ?? null,
        },
      });

      if (!singleOk) {
        return simWorldFailure(
          'single OPEN PR unexpectedly emitted lineage-threshold-needs-human or misselected base',
          JSON.stringify(first),
        );
      }
      if (!repeatedOk) {
        return simWorldFailure(
          'repeated single OPEN PR dispatch did not preserve single-pr without lineage-threshold-needs-human',
          JSON.stringify(second),
        );
      }
      if (!thresholdOk) {
        return simWorldFailure(
          'two OPEN PRs did not emit expected lineage-threshold-needs-human boundary event',
          JSON.stringify(atThreshold),
        );
      }

      return { ok: true };
    },
  },
];
