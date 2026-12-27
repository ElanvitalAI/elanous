import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queueReviewedPrRebuild } from '../../../cli/land-graph-cli.js';
import { listHarnessQueue } from '../../../harness/harness-queue.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49453',
  title: 'Legacy findings and distinct source heads survive real review rebuild dispatch',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, 'review-results');
    mkdirSync(dir, { recursive: true });
    const heads = ['a'.repeat(40), 'a'.repeat(12) + 'b'.repeat(28)];
    const long = `  ${'legacy finding '.repeat(12)}end  `;
    const object = `  ${'object finding '.repeat(12)}end  `;
    const next = 'second head finding';
    const target = { repo: 'fixture/rebuild', cwd: root };
    const policy = { base: 'main', seat: 'OP' };
    const opts = { onBase: (paths: readonly string[]) => paths };
    const dispatch = async (pr: number, head: string, mustFix: unknown[]) => {
      writeFileSync(join(dir, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
        reviewed: true, verdict: 'fail', headCommit: head, model: resourceFacts().review.primary, securityFindings: [], mustFix,
      }));
      const result = await queueReviewedPrRebuild(dir, { number: pr, head, files: ['a.ts'] }, target, policy, root, opts);
      return { result, row: listHarnessQueue({ root }).find(row => row.id === result.id) };
    };
    const first = await dispatch(1, heads[0]!, [long, { text: object }]);
    const second = await dispatch(1, heads[1]!, [next]);
    const empty = await dispatch(2, 'c'.repeat(40), []);
    const failures: string[] = [];
    const check = (part: string, expected: string, observed: string, ok: boolean) => {
      if (!ok) failures.push(`${part}: expected ${expected}; observed ${observed}`);
    };
    const firstText = first.row?.input ?? '';
    const firstLaunch = first.row?.launchArgs?.[2] ?? '';
    const secondText = second.row?.input ?? '';
    const secondLaunch = second.row?.launchArgs?.[2] ?? '';
    const legacyOk = [long, object].every(f => firstText.includes(f) && firstLaunch.includes(f));
    const headOk = !second.result.existing && second.result.id !== first.result.id
      && secondText.includes(heads[1]!) && secondText.includes(next) && !secondText.includes(long)
      && secondLaunch === secondText && firstText.includes(heads[0]!) && firstLaunch === firstText;
    const emptyOk = !!empty.row && !empty.row.input.includes('open core must-fix') && empty.row.launchArgs?.[2] === empty.row.input;
    check('C1', 'complete legacy findings and requested second head in queue input and launch', `legacy=${legacyOk}, secondHead=${headOk}`, legacyOk && headOk);
    check('E1', 'complete long string and object, distinct head finding, and empty list', `legacy=${legacyOk}, secondHead=${headOk}, empty=${emptyOk}`, legacyOk && headOk && emptyOk);
    check('U1', 'real review dispatch returns rows for both requested heads with their complete findings', `legacy=${legacyOk}, secondHead=${headOk}`, legacyOk && headOk);
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
