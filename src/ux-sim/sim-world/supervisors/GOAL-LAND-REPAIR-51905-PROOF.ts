import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { makeScenario as makeFuMainScenario } from '../ops/fu-main-bd623b398ffec962f4d6.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 51905;
const REPAIRED_HEAD = 'a'.repeat(40);
const OLD_HEAD = '801fa85debde'.padEnd(40, '0');
const TEST_FILE = 'sample.test.ts';
const TEST_NAME = 'designated target test';
const TARGET_HASH = createHash('sha256')
  .update(JSON.stringify(['test', `${TEST_FILE} > ${TEST_NAME}`, `${TEST_FILE} > ${TEST_NAME}`]))
  .digest('hex')
  .slice(0, 20)
  .toUpperCase();

function setupIsolatedRepo(root: string, mainSource: string, checkoutSource?: string) {
  const repo = join(root, 'repo');
  const state = join(root, 'state');
  mkdirSync(repo, { recursive: true });
  mkdirSync(state, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repo, encoding: 'utf8' },
    ).trim();
  git('init', '-q', '-b', 'feature');
  writeFileSync(join(repo, TEST_FILE), mainSource);
  git('add', TEST_FILE);
  git('commit', '-qm', 'baseline');
  const mainSha = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', mainSha);
  if (checkoutSource !== undefined) writeFileSync(join(repo, TEST_FILE), checkoutSource);
  return { repo, state, mainSha };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51905-PROOF',
  title: 'PR #51905 merges origin/main keeping both behaviours and lands only on a green same-head receipt',
  async run(ctx) {
    // 1. Keep both origin/main's isolated git-archive materialization (no git worktree add) and #51905's JUnit testcase proof.
    const greenEvents: Array<{ name: string; data: Readonly<Record<string, unknown>> }> = [];
    const greenSetup = setupIsolatedRepo(
      join(ctx.universeRoot, 'fu-main-green'),
      `import { test, expect } from 'bun:test';\ntest(${JSON.stringify(TEST_NAME)}, () => { expect(1).toBe(1); });\n`,
      `import { test, expect } from 'bun:test';\ntest.skip(${JSON.stringify(TEST_NAME)}, () => { expect(1).toBe(1); });\n`,
    );
    const greenResult = await makeFuMainScenario(greenSetup.repo, 1, TEST_FILE, TEST_NAME, TARGET_HASH).run({
      ...ctx,
      universeRoot: greenSetup.state,
      recorder: { ...ctx.recorder, event: (name, data) => { greenEvents.push({ name, data: data ?? {} }); ctx.recorder.event(name, data); } },
    });
    if (!greenResult.ok) {
      return simWorldFailure(greenResult.diff ?? greenResult.reason ?? 'fu-main green check failed', 'merged fu-main scenario must pass on clean main even when checkout skips');
    }
    const mainRun = greenEvents.find(e => e.name === 'main-run');
    if (
      mainRun?.data.sha !== greenSetup.mainSha ||
      mainRun?.data.test !== TEST_NAME ||
      !String(mainRun?.data.tail ?? '').includes(`(pass) ${TEST_NAME}`) ||
      existsSync(join(greenSetup.repo, '.git', 'worktrees'))
    ) {
      return simWorldFailure(JSON.stringify({ mainRun, hasWorktrees: existsSync(join(greenSetup.repo, '.git', 'worktrees')) }), 'main-run event or isolated archive check failed');
    }

    // 2. E1: If main's designated test is skipped/failing while another test passes, the merged scenario must fail.
    const redSetup = setupIsolatedRepo(
      join(ctx.universeRoot, 'fu-main-red'),
      `import { test, expect } from 'bun:test';\ntest.skip(${JSON.stringify(TEST_NAME)}, () => { expect(1).toBe(1); });\ntest('other passing test', () => { expect(1).toBe(1); });\n`,
      `import { test, expect } from 'bun:test';\ntest(${JSON.stringify(TEST_NAME)}, () => { expect(1).toBe(1); });\n`,
    );
    const redResult = await makeFuMainScenario(redSetup.repo, 1, TEST_FILE, TEST_NAME, TARGET_HASH).run({
      ...ctx,
      universeRoot: redSetup.state,
      recorder: { ...ctx.recorder, event: () => {} },
    });
    if (redResult.ok) {
      return simWorldFailure('fu-main scenario passed when main skipped designated test', 'E1 must fail when main turns red');
    }

    // 3. U1: Land tick admits #51905 only on a non-conflicting same-head green receipt.
    const pr: PrInfo = {
      number: PR,
      head: REPAIRED_HEAD,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: '[OP] FU-MAIN-BD623B398FFEC962F4D6 — identity resolution against main tests',
      author: 'OP',
      files: [
        'src/ux-sim/sim-world/ops/fu-main-bd623b398ffec962f4d6.ts',
        'src/ux-sim/sim-world/ops/fu-main-bd623b398ffec962f4d6.test.ts',
      ],
    };

    const cases = ['green', 'wrong-head', 'red', 'conflict', 'review-fail'] as const;
    for (const outcome of cases) {
      const root = join(ctx.universeRoot, outcome);
      mkdirSync(root, { recursive: true });
      const receiptHead = outcome === 'wrong-head' ? OLD_HEAD : REPAIRED_HEAD;
      const receipt: Receipt = {
        dir: root,
        rawDir: root,
        host: 'synthetic',
        head: receiptHead,
        focused: ['src/ux-sim/sim-world/ops/fu-main-bd623b398ffec962f4d6.test.ts'],
        focusedExit: outcome === 'red' ? 1 : 0,
        ...(outcome === 'conflict' ? { red: { failed: [{ name: 'merge-main', exit: 1 }] } } : {}),
      };
      let calls = 0;
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T00:00:00Z'),
        stateRoot: root,
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => (number === PR && wanted === receipt.head ? receipt : null),
        olderReceiptHead: () => (outcome === 'wrong-head' ? OLD_HEAD : null),
        reviewHold: (candidate) => {
          if (candidate.head !== REPAIRED_HEAD) {
            throw new Error(`unexpected head ${candidate.head}`);
          }
          return outcome === 'review-fail'
            ? { admit: false as const, cls: 'review-fail' as const, why: 'synthetic failed review' }
            : { admit: true as const, via: 'clear' as const, why: 'synthetic clear review' };
        },
        focused: () => ({ pass: outcome === 'red' ? 0 : 1, fail: outcome === 'red' ? 1 : 0 }),
        security: () => [],
        land: async (_pr, got) => {
          if (got.head !== REPAIRED_HEAD) throw new Error(`wrong head ${got.head}`);
          calls++;
          return { rc: 0, text: 'synthetic merge' };
        },
        post: () => {},
        record: () => {},
      };

      const result = await tickLand(deps);
      if (result.error) {
        return simWorldFailure(result.error, `tickLand failed on ${outcome}`);
      }
      const decision = result.decisions.find(d => d.pr === PR);
      const shouldLand = outcome === 'green';
      if ((decision?.action === 'land') !== shouldLand || calls !== (shouldLand ? 1 : 0) || result.landed.includes(PR) !== shouldLand) {
        return simWorldFailure(JSON.stringify({ outcome, decision, calls, landed: result.landed }), 'unexpected landing decision');
      }
      if (outcome === 'wrong-head' && decision?.cls !== 'stale-head') {
        return simWorldFailure(JSON.stringify(decision), 'wrong-head must classify as stale-head');
      }
      if (outcome === 'conflict' && decision?.cls !== 'merge-conflict') {
        return simWorldFailure(JSON.stringify(decision), 'conflict receipt must classify as merge-conflict');
      }
      if (outcome === 'red' && decision?.cls !== 'baseline-failing-focused') {
        return simWorldFailure(JSON.stringify(decision), 'red focused receipt must classify as baseline-failing-focused');
      }
      ctx.recorder.event('land-repair.51905', { outcome, cls: decision?.cls ?? null, calls });
    }

    return { ok: true };
  },
}];
