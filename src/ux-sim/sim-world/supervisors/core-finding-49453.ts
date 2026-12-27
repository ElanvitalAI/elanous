import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queueReviewedPrRebuild } from '../../../cli/land-graph-cli.js';
import { listHarnessQueue } from '../../../harness/harness-queue.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-49453',
    title: 'Legacy mustFix in readTerraReview preserves verbatim findings into rebuild queue',
    async run(ctx) {
      const root = ctx.universeRoot;
      const policy = { base: 'main', seat: 'OP' };
      const target = { repo: 'fixture/rebuild', cwd: root };
      const opts = { onBase: (paths: readonly string[]) => paths };
      const dir = join(root, 'review-results');
      mkdirSync(dir, { recursive: true });

      const head = 'c'.repeat(40);
      const longWhitespaceFinding =
        '  legacy must-fix finding with leading and trailing spaces that exceeds 120 characters so slice(0, 120) or trim() would corrupt the original text in queue input and launchArgs[2]  ';
      const objFinding =
        '\tlegacy object must-fix finding with tab and space padding that is longer than 120 characters so neither trim nor slice may alter the verbatim finding ';
      const disposedFinding = 'disposed legacy finding that must stay excluded';

      writeFileSync(join(dir, `pr-1-${head.slice(0, 12)}.json`), JSON.stringify({
        reviewed: true,
        verdict: 'fail',
        headCommit: head,
        model: resourceFacts().review.primary,
        securityFindings: [],
        mustFix: [
          longWhitespaceFinding,
          { text: objFinding },
          '   ',
          { text: disposedFinding, disposition: 'fixed-elsewhere' },
        ],
      }));

      await queueReviewedPrRebuild(dir, { number: 1, head, files: ['a.ts'] }, target, policy, root, opts);

      const stale = head.slice(0, 12) + 'd'.repeat(28);
      writeFileSync(join(dir, `pr-2-${head.slice(0, 12)}.json`), JSON.stringify({
        reviewed: true,
        verdict: 'fail',
        headCommit: head,
        model: resourceFacts().review.primary,
        securityFindings: [],
        mustFix: ['stale legacy finding'],
      }));
      await queueReviewedPrRebuild(dir, { number: 2, head: stale, files: ['a.ts'] }, target, policy, root, opts);

      const rows = listHarnessQueue({ root });
      assert.equal(rows.length, 2);

      const input = rows[0]!.input;
      const launchArg = readFileSync(rows[0]!.launchArgs![2]!, 'utf8');
      assert.ok(input.includes(`- ${longWhitespaceFinding}\n`), `queue input missing verbatim string finding: ${input}`);
      assert.ok(input.includes(`- ${objFinding}\n`), `queue input missing verbatim object finding: ${input}`);
      assert.ok(launchArg.includes(`- ${longWhitespaceFinding}\n`), `launchArgs[2] missing verbatim string finding: ${launchArg}`);
      assert.ok(launchArg.includes(`- ${objFinding}\n`), `launchArgs[2] missing verbatim object finding: ${launchArg}`);
      assert.ok(launchArg.includes(input));
      assert.ok(!input.includes(disposedFinding));
      assert.ok(!input.includes('-    \n'));
      assert.ok(!rows[1]!.input.includes('stale legacy finding'));

      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, findingsCount: 2 });
      return { ok: true };
    },
  },
];
