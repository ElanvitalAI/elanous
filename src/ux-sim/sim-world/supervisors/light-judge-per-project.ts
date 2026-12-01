import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { executeLightJudgeAutoMerge, loadLightJudgePolicy } from '../../../kit/light-judge/index.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_YAML = join(REPO, 'graphs/policies/light-judge-per-project.yaml');
const VALID_SHA256 = 'b'.repeat(64);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-LIGHT-JUDGE-PER-PROJECT',
    title: 'Seat-free per-project light judge verifies same-head receipt + sim and gates auto-merge',
    async run(ctx) {
      const policy = loadLightJudgePolicy(POLICY_YAML);
      const head = `headseed000${ctx.seed}`;

      const passRes = await executeLightJudgeAutoMerge(
        policy,
        {
          projectId: `proj-s${ctx.seed}`,
          prNumber: 43000 + ctx.seed,
          currentHeadSha: head,
          changedPaths: ['src/domains/demo.ts'],
          receipt: { headSha: head, status: 'LIGHT_PASS_NOT_FULL_GATE', receiptSha256: VALID_SHA256 },
          sim: { headSha: head, passedScenarios: 5, regressions: 0, malformed: 0, engines: ['legacy', 'graph'] },
        },
        { merge: async (pr, h) => ({ receiptId: `m:${pr}:${h}` }) },
      );

      let driftedMerged = false;
      const driftRes = await executeLightJudgeAutoMerge(
        policy,
        {
          projectId: `proj-s${ctx.seed}`,
          prNumber: 43100 + ctx.seed,
          currentHeadSha: head,
          changedPaths: ['src/domains/demo.ts'],
          receipt: { headSha: 'stale0000000', status: 'GREEN', receiptSha256: VALID_SHA256 },
          sim: { headSha: head, passedScenarios: 5, regressions: 0, malformed: 0, engines: ['legacy', 'graph'] },
        },
        {
          merge: async () => {
            driftedMerged = true;
            return { receiptId: 'invalid' };
          },
        },
      );

      ctx.recorder.event('light.judge.project', {
        passBadge: passRes.verdict.badge,
        passMerged: passRes.merged,
        driftBadge: driftRes.verdict.badge,
        driftedMerged,
      });

      const ok = passRes.verdict.badge === 'verified'
        && passRes.verdict.judgeSeatRequired === false
        && passRes.merged === true
        && driftRes.verdict.badge === 'unverified'
        && driftRes.merged === false
        && !driftedMerged;

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'light-judge badge or auto-merge gate mismatch',
            diff: JSON.stringify({
              passBadge: passRes.verdict.badge,
              passMerged: passRes.merged,
              driftBadge: driftRes.verdict.badge,
              driftedMerged,
            }),
          };
    },
  },
];
