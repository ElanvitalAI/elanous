// GOAL-LINT-SCOPE-STOP-CONTRADICTION — Refuse goals whose stop-if-out-of-list clause conflicts with unlisted wiring targets
// before spawning any child, allow goals that list their wiring targets (E1), and classify zero-change blocked runs as
// `scope-blocked` with a suggested next move instead of `unclassified` aborted (0.4.10 P0).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { runDevPipeline, buildSelfImplementDevSpec } from '../../../self-dev/dev-pipeline.js';
import { classifyRunFailure, runFailureEvidence } from '../../../kit/failure-class/run.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { detectScopeStopContradiction, lintGoalFile } from '../../../self-implement/goal-author.js';
import {
  classifyTerminalHarnessFailure,
  classifyZeroChangeBlockedJob,
  isZeroChangeScopeBlocked,
  readRunStopRecord,
  recordRunStop,
  scopeBlockedNextMove,
} from '../../../self-implement/run-stop.js';
import { AUTOHEAL_ACTION_BY_CLASS } from '../../../self-implement/stop-autoheal.js';
import { dispatchElanousAutopilotLaunch } from '../../../tool-runtime/elanous-autopilot-launch-runtime.js';
import type { AcpAgent } from '../../../acp/client.js';
import type { ReferencedFileReadResult } from '../../../self-implement/goal-file-reader.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

interface ImmuneGoalSpec {
  readonly id: string;
  readonly targetPath: string;
  readonly wiringTarget: string;
  readonly stopClause: string;
  readonly wiringClause: string;
}

const IMMUNE_1209_GOALS: readonly ImmuneGoalSpec[] = [
  {
    id: 'IMMUNE-VACCINE-PULSE-1',
    targetPath: 'src/kit/immune/vaccine.ts',
    wiringTarget: 'src/guardian-agent/pulse.ts',
    stopClause: 'Do not modify files outside the file list; stop immediately if edits outside the listed paths are required (`stop-if-out-of-list`).',
    wiringClause: '- [wiring] Wire registerVaccineMetrics() into src/guardian-agent/pulse.ts and emit telemetry on each pulse.',
  },
  {
    id: 'IMMUNE-TREG-GRAPH-2',
    targetPath: 'src/kit/immune/treg.ts',
    wiringTarget: 'src/kit/fleet-conductor/graph-nodes.ts',
    stopClause: '대상 경로 목록 밖 파일 수정 금지 — 목록 밖 수정이 필요하면 변경 없이 즉시 중단한다.',
    wiringClause: '- Call checkTreatment() from src/kit/fleet-conductor/graph-nodes.ts to enforce repeat-limit stops.',
  },
  {
    id: 'IMMUNE-BCELL-PATROL-3',
    targetPath: 'src/kit/immune/b-cell.ts',
    wiringTarget: 'src/kit/immune/body-patrol.ts',
    stopClause: 'Stop-if-out-of-list: abort without changes if any required file is outside the target paths.',
    wiringClause: 'Connect detectRecurringAntigen() into src/kit/immune/body-patrol.ts patrol cycle.',
  },
  {
    id: 'IMMUNE-REPAIR-STALL-4',
    targetPath: 'src/kit/immune/repair-stall.ts',
    wiringTarget: 'src/guardian-agent/def.ts',
    stopClause: '허용 목록 밖 파일은 건드리지 말며 목록 밖 변경이 필요하면 멈춘다.',
    wiringClause: '배선 대상: src/guardian-agent/def.ts\n- Register stall breaker action in agent definition.',
  },
  {
    id: 'IMMUNE-QUEUE-PATROL-5',
    targetPath: 'src/kit/immune/queue-patrol.ts',
    wiringTarget: 'src/steward/resync-tick.ts',
    stopClause: 'Never edit outside the listed target files; refuse and halt if out-of-list files must change.',
    wiringClause: '- [wiring] Subscribe queue patrol handler in src/steward/resync-tick.ts tick loop.',
  },
];

const validContract: GoalContract = {
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'Scope-stop contradiction is prevented before spawn', security4: 'none', proof: { kind: 'test', ref: 'src/self-implement/goal-file-lint.test.ts', status: 'exists' } }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Listed wiring target passes lint', expect: 'fixed', proof: { kind: 'test', ref: 'src/self-implement/goal-file-lint.test.ts', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Refuse five contradictory immune goals pre-launch', proof: { kind: 'synthetic', ref: 'bun test src/self-implement/goal-file-lint.test.ts', status: 'exists' } }],
};

export function renderCanonicalGoal(options: {
  readonly id: string;
  readonly declaredTargets: readonly string[];
  readonly stopClause: string;
  readonly wiringClause: string;
}): string {
  return [
    `# ${options.id}`,
    `대상 경로: ${options.declaredTargets.join(' · ')}`,
    '',
    '## PROBLEM',
    'Immune batch goal needs cross-module wiring.',
    '',
    '## WHAT TO BUILD',
    options.wiringClause,
    '',
    '## ACCEPTANCE CRITERIA',
    `- Checkable requested criterion: Implement ${options.declaredTargets[0]}`,
    '',
    '## REQUIRED EVIDENCE',
    options.wiringClause.startsWith('- [wiring]') ? options.wiringClause : `- [wiring] ${options.wiringClause}`,
    '',
    '## TRACED PATHS',
    ...options.declaredTargets.map((target) => `- ${target}`),
    '',
    '## SCOPE BOUNDARY',
    `- ${options.stopClause}`,
    '',
    '## 답하지 못하는 것',
    '- none',
    '',
    '## 불변식',
    `- ${options.stopClause}`,
    '',
    '## 판정 신호',
    '- Observed: goal lint rejects conflicting stop-if-out-of-list goals',
    '',
    contractDocumentBlock(validContract),
    '',
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LINT-SCOPE-STOP-CONTRADICTION',
    title: 'Real entry point handles the synthetic event and preserves out-of-scope behavior',
    async run(ctx) {
      const baseDir = ctx.universeRoot && ctx.universeRoot !== '/nonexistent'
        ? join(ctx.universeRoot, `scope-stop-${ctx.engine}-${ctx.seed}`)
        : mkdtempSync(join(tmpdir(), 'scope-stop-sim-'));
      mkdirSync(baseDir, { recursive: true });
      const cleanup = !ctx.universeRoot || ctx.universeRoot === '/nonexistent';

      try {
        const goalsDir = join(baseDir, 'goals');
        mkdirSync(goalsDir, { recursive: true });

        // U1 + C1 part 1: all five 12-09 immune goals with unlisted wiring targets are refused before any child spawns.
        let spawnCountOnContradictory = 0;
        const refusedGoals: Array<{ id: string; missing: readonly string[] }> = [];

        for (const spec of IMMUNE_1209_GOALS) {
          const document = renderCanonicalGoal({
            id: spec.id,
            declaredTargets: [spec.targetPath],
            stopClause: spec.stopClause,
            wiringClause: spec.wiringClause,
          });
          const goalPath = join(goalsDir, `${spec.id}.md`);
          writeFileSync(goalPath, document, 'utf8');

          const contradiction = detectScopeStopContradiction(document);
          if (!contradiction.contradicted || !contradiction.missingWiringTargets.includes(spec.wiringTarget)) {
            return fail('contradiction-not-detected', { id: spec.id, contradiction });
          }

          const existingFiles = new Map<string, string>([
            [spec.targetPath, 'export const target = true;\n'],
            [spec.wiringTarget, 'export const wiring = true;\n'],
          ]);

          const readRef = (path: string): ReferencedFileReadResult => existingFiles.has(path)
            ? { kind: 'ok', contents: existingFiles.get(path)! }
            : { kind: 'missing' };

          const findings = lintGoalFile(document, 'main', {
            readReferencedFile: readRef,
          });
          if (!findings.some((f) => f.level === 'ERROR' && f.tag === 'out-of-target-requirement' && f.message.includes('scope-stop-contradiction') && f.message.includes(spec.wiringTarget))) {
            return fail('lint-missing-error', { id: spec.id, findings });
          }

          const autopilotRes = await dispatchElanousAutopilotLaunch(
            { mission: 'run immune goal', goalFile: goalPath },
            {
              readGoalFile: (path) => readFileSync(path, 'utf8'),
              branch: () => 'main',
              readReferencedFile: readRef,
              spawnAgent: async () => {
                spawnCountOnContradictory += 1;
                throw new Error('child should never spawn on contradictory goal');
              },
            },
          );
          if (autopilotRes.ok || autopilotRes.termination.kind !== 'error' || autopilotRes.termination.message !== 'goal-lint-failed') {
            return fail('autopilot-did-not-refuse', { id: spec.id, autopilotRes });
          }

          const devSpec = buildSelfImplementDevSpec({
            feature: `Execute ${spec.id}`,
            goalFile: goalPath,
            draft: true,
          });
          let pipelineRefused = false;
          try {
            await runDevPipeline(devSpec, {
              cwd: baseDir,
              branch: () => 'main',
              readFile: (path) => readFileSync(path, 'utf8'),
              readReferencedFile: readRef,
              runSelfImplement: async () => {
                spawnCountOnContradictory += 1;
                throw new Error('child should never spawn on contradictory goal');
              },
            });
          } catch (error) {
            if (String(error).includes('scope-stop-contradiction')) pipelineRefused = true;
          }
          if (!pipelineRefused) {
            return fail('pipeline-did-not-refuse', { id: spec.id });
          }

          // Also exercise file-backed launch input directly through runDevPipeline preflight.
          let filePipelineRefused = false;
          try {
            await runDevPipeline(
              { input: { file: goalPath }, executor: { kind: 'self' } },
              {
                cwd: baseDir,
                branch: () => 'main',
                readFile: (path) => readFileSync(path, 'utf8'),
                readReferencedFile: readRef,
              },
            );
          } catch (error) {
            if (String(error).includes('scope-stop-contradiction')) filePipelineRefused = true;
          }
          if (!filePipelineRefused) {
            return fail('file-pipeline-did-not-refuse', { id: spec.id });
          }

          refusedGoals.push({ id: spec.id, missing: contradiction.missingWiringTargets });
        }

        if (spawnCountOnContradictory !== 0) {
          return fail('spawn-leaked-before-refusal', { spawnCountOnContradictory });
        }

        // E1: when the goal lists its wiring target in 대상 경로, it passes the lint and reaches launch.
        const firstSpec = IMMUNE_1209_GOALS[0]!;
        const validGoal = renderCanonicalGoal({
          id: `${firstSpec.id}-VALID`,
          declaredTargets: [firstSpec.targetPath, firstSpec.wiringTarget],
          stopClause: firstSpec.stopClause,
          wiringClause: firstSpec.wiringClause,
        });
        const validPath = join(goalsDir, `${firstSpec.id}-VALID.md`);
        writeFileSync(validPath, validGoal, 'utf8');
        const validFindings = lintGoalFile(validGoal, 'main', {
          readReferencedFile: () => ({ kind: 'ok', contents: 'export const ok = true;\n' }),
        });
        if (validFindings.some((f) => f.level === 'ERROR' && f.message.includes('scope-stop-contradiction'))) {
          return fail('valid-goal-false-positive', { validFindings });
        }

        let validSpawned = 0;
        const validLaunch = await dispatchElanousAutopilotLaunch(
          { mission: 'run valid immune goal', goalFile: validPath },
          {
            readGoalFile: (path) => readFileSync(path, 'utf8'),
            branch: () => 'main',
            readReferencedFile: () => ({ kind: 'ok', contents: 'export const ok = true;\n' }),
            spawnAgent: async () => {
              validSpawned += 1;
              return {
                newSession: async () => 'sess-valid',
                prompt: async () => ({ stopReason: 'end_turn' }),
                cancel: async () => {},
              } as unknown as AcpAgent;
            },
          },
        );
        if (validLaunch.diagnostics.some((d) => d.level === 'ERROR' && d.message.includes('scope-stop-contradiction')) || validSpawned !== 1) {
          return fail('valid-goal-blocked-at-launch', { validLaunch, validSpawned });
        }

        // C1 part 2: zero-change blocked run is classified `scope-blocked` with a suggested nextMove.
        const contradictoryGoal = renderCanonicalGoal({
          id: firstSpec.id,
          declaredTargets: [firstSpec.targetPath],
          stopClause: firstSpec.stopClause,
          wiringClause: firstSpec.wiringClause,
        });
        const jobResult = {
          taskId: `immune-job-${ctx.seed}`,
          feature: contradictoryGoal,
          status: 'failed' as const,
          stage: 'aborted' as const,
          completionDisposition: 'completed-without-changes' as const,
          error: { code: 'SELF_IMPL_FAILED', message: 'aborted with zero changes under stop-if-out-of-list' },
        };
        const classified = classifyZeroChangeBlockedJob(jobResult);
        if (!classified || classified.kind !== 'scope-blocked' || classified.action !== 'needs-human' || !classified.nextMove.includes(firstSpec.wiringTarget)) {
          return fail('missing-next-move', { classified });
        }

        const harnessStopClass = classifyTerminalHarnessFailure({
          stage: 'aborted',
          completionDisposition: 'completed-without-changes',
          worktreeClean: true,
          goalText: contradictoryGoal,
        });
        if (harnessStopClass !== 'scope-blocked') {
          return fail('wrong-harness-stop-class', { harnessStopClass });
        }

        const runId = `scope-stop-sim-${ctx.seed}-${randomBytes(4).toString('hex')}`;
        const writtenEntries: unknown[] = [];
        const stopEntry = recordRunStop(
          {
            runId,
            site: 'implement-aborted',
            class: isZeroChangeScopeBlocked({
              completionDisposition: 'completed-without-changes',
              worktreeClean: true,
              goalText: contradictoryGoal,
            }) ? 'scope-blocked' : 'unclassified',
            cause: `scope-blocked: stop-if-out-of-list conflicts with ${firstSpec.wiringTarget}`,
            evidenceRef: `run-ledger:${runId}:implemented`,
            nextMove: scopeBlockedNextMove([firstSpec.wiringTarget]),
          },
          (entry) => { writtenEntries.push(entry); },
        );
        const persisted = readRunStopRecord(stopEntry);
        if (!persisted || persisted.class !== 'scope-blocked' || !persisted.nextMove.includes(firstSpec.wiringTarget)) {
          return fail('wrong-persisted-stop', { persisted });
        }
        const runFailure = classifyRunFailure(runFailureEvidence({
          terminal: { kind: 'stop', cls: persisted.class, site: persisted.site },
          lastNodeOutcome: 'aborted',
        }));
        if (runFailure.code !== 'scope-blocked' || runFailure.cls !== 'run:scope-blocked') {
          return fail('wrong-run-failure-class', { runFailure });
        }
        if (AUTOHEAL_ACTION_BY_CLASS['scope-blocked'] !== 'needs-owner') {
          return fail('missing-autoheal-mapping', { action: AUTOHEAL_ACTION_BY_CLASS['scope-blocked'] });
        }

        ctx.recorder.event('scope-stop-contradiction-verified', {
          refusedCount: refusedGoals.length,
          spawnCountOnContradictory,
          validSpawned,
          failureKind: classified.kind,
          harnessStopClass,
          stopClass: persisted.class,
          nextMove: persisted.nextMove,
        });

        return {
          ok: true,
          reason: `refused ${refusedGoals.length} contradictory immune goals before spawn; allowed listed wiring target; classified zero-change abort as scope-blocked`,
        };
      } finally {
        if (cleanup) rmSync(baseDir, { recursive: true, force: true });
      }
    },
  },
];
