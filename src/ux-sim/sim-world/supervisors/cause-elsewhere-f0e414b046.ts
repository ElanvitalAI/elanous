// CAUSE-ELSEWHERE-F0E414B046 — The review queue scene has one expect file and it is found in any spelling
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { exerciseReviewQueue } from './REVIEW-QUEUE-NEVER-RUN.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness } from '../judge/review-verdict-devices.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-64539-PROOF',
    title: 'Review queue proof and current oversized routing run together',
    async run(ctx) {
      const packRoot = resolve(import.meta.dir, '../../worlds');
      const runDir = mkdtempSync(join(ctx.universeRoot, 'land-repair-64539-'));
      try {
        const expectFile = join(packRoot, 'expect', 'supervisors', 'cause-elsewhere-f0e414b046.json');
        for (const [only, verdict, reason] of [
          ['CAUSE-ELSEWHERE-F0E414B046', 'pass', null],
          ['REVIEW-OVER-INPUT-ROUTING-PENDING', 'xfail', 'oversized-input-rerouted'],
        ] as const) {
          const result = await runSimWorldPackInProcess({
            world: 'supervisors', packRoot, only, seed: ctx.seed, engine: 'both',
            expectFile, expectBaseFile: null, runDir: join(runDir, only),
          });
          ctx.recorder.event('land-repair-proof', { only, rows: result.rows });
          if (result.rows.length !== 2 || result.rows.some(row => row.verdict !== verdict || row.observedReason !== reason))
            return simWorldFailure(`Unexpected ${only} result: ${JSON.stringify(result.rows)}`);
        }
        return { ok: true as const };
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'CAUSE-ELSEWHERE-F0E414B046',
    title: 'The review queue scene has one expect file and it is found in any spelling',
    async run(ctx) {
      const packRoot = resolve(import.meta.dir, '../../worlds');
      const expectSupervisorsDir = join(packRoot, 'expect', 'supervisors');
      const files = readdirSync(expectSupervisorsDir);
      const caseMatches = files.filter(name => name.toLowerCase() === 'review-queue-never-run.json');
      ctx.recorder.event('c1.expect-dir-scan', { caseMatches });
      if (caseMatches.length !== 1) {
        return simWorldFailure(`C1 failed: expected one expect file for the scene in one spelling, found [${caseMatches.join(', ')}]`);
      }

      const table = readSimWorldExpectTable(join(packRoot, 'sim-world-expect.json'));
      const entry = table.entries['supervisors/REVIEW-QUEUE-NEVER-RUN'];
      ctx.recorder.event('e1.expect-entry', { expect: entry?.expect ?? null, greenSince: entry?.greenSince ?? null });
      if (entry?.expect !== 'green' || entry?.greenSince !== '2027-01-04') {
        return simWorldFailure(
          `E1 failed: supervisors/REVIEW-QUEUE-NEVER-RUN expect=${entry?.expect ?? 'missing'} greenSince=${entry?.greenSince ?? 'missing'}`,
        );
      }

      const queueCheck = await exerciseReviewQueue(ctx, 'train');
      if (!queueCheck.ok) {
        return simWorldFailure(`E1 failed: exerciseReviewQueue(train) failed: ${queueCheck.reason}`);
      }

      const runDir = mkdtempSync(join(ctx.universeRoot, 'cause-elsewhere-'));
      try {
        const result = await runSimWorldPackInProcess({
          world: 'supervisors',
          packRoot,
          only: 'REVIEW-QUEUE-NEVER-RUN',
          seed: 1,
          engine: 'both',
          // Asked for in small letters on purpose: main's file is written in capitals and the runner finds it.
          expectFile: join(packRoot, 'expect', 'supervisors', 'review-queue-never-run.json'),
          expectBaseFile: null,
          runDir,
        });
        const verdicts = result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`);
        ctx.recorder.event('u1.lowercase-expect-run', { verdicts });
        if (verdicts.join(',') !== 'legacy:pass:pass,graph:pass:pass') {
          return simWorldFailure(`U1 failed: lowercase expectFile verdicts=${verdicts.join(',')}`);
        }
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }

      return { ok: true as const };
    },
  },
  {
    id: 'REVIEW-OVER-INPUT-ROUTING-PENDING',
    title: 'An oversized review input must not be sent to another reviewer',
    async run(ctx) {
      const old = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
      try {
        // source: src/ux-sim/sim-world/enterprise/review-input-no-silent-truncation.ts — fits terra but not gemini-acp.
        const diff = 'diff --git a/x b/x\n@@ -0,0 +1 @@\n+' + 'x'.repeat(240274) + '\n';
        const h = harness({ ghDiff: { status: 0, stdout: diff, stderr: '' } });
        h.deps.envModel = () => undefined;
        h.deps.reviewRepositoryPath = ctx.universeRoot;
        h.deps.decideReviewer = pr => ({
          pr, primary: 'gemini-acp', reviewer: 'gemini-acp', order: ['gemini-acp', 'terra'],
          fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 1, total: 2,
          fingerprint: 'reviewer=gemini-acp · primary=gemini-acp', line: 'sim',
        });
        let calls = 0;
        h.deps.reviewPullRequest = (input, llm) => reviewPullRequest(input, async prompt => {
          calls++;
          await llm(prompt);
          return 'VERDICT: PASS\nREQUIREMENT-CHECK:\n- goal: review\n- split: single change\n- universe: isolated\n- coreEdge: input size';
        });
        const outcome = await runSelfReviewCliCommand(['46555'], { json: true, intent: 'Preserve the whole change', noContextPack: true }, h.deps);
        const row = outcome.results[0];
        ctx.recorder.event('oversized-input-routing', { calls, reviewer: row?.reviewer, refusal: row?.refusal });
        if (calls || row?.refusal !== 'input-too-large' || outcome.failed !== 1)
          return simWorldFailure(`Expected refusal without a replacement reviewer; calls=${calls}, reviewer=${row?.reviewer}, refusal=${row?.refusal}`, 'oversized-input-rerouted');
        return { ok: true as const };
      } finally {
        if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = old;
      }
    },
  },
];
