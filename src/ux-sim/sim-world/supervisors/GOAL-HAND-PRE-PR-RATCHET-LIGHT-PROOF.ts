import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePrManager, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { changedRules } from '../../../../scripts/ratchets/changed-rules.js';
import { scanSource } from '../../../../scripts/ratchets/test-interference-patterns.js';
import { createTempGitRepo } from '../../temp-git-repo.js';
import type { SimWorldScenario } from '../types.js';

function observeHandPreflight(manual: boolean) {
  const branch = 'hand/proof';
  const file = 'src/example.test.ts';
  const fixture = createTempGitRepo({ branch, files: {
    'graphs/policies/always-ratchets.yaml': 'schema: 1\ntests: []\n',
    '.rules/sample.md': '---\nid: example\nsources:\n  - src/example.test.ts\n---\n',
    'src/data.fixture.ts': 'export const MAX_WAIT_MS = 42;',
    ...(manual ? { 'src/prod.ts': 'export const MAX_WAIT_MS = 42;' } : {}),
    'docs/example.md': 'The example value must be positive.',
    'src/example.ts': 'export const value = true;',
    [file]: "import {test, expect} from 'bun:test';\ntest('example', async () => {\n  const { value } = await import('./example.js');\n  // docs/example.md\n  expect(Number(value)).toBeGreaterThan(0);\n});",
  } });
  try {
    writeFileSync(join(fixture.repo, 'README.md'), 'hand');
    let body = '';
    const run: CmdRunner = (cmd, args) => {
      if (cmd === 'git') {
        try {
          return { ok: true, out: fixture.git(fixture.repo, ['-c', 'user.name=Hand', '-c', 'user.email=hand@example.com', ...args.filter(a => a !== '--force')]) };
        } catch (error) { return { ok: false, out: '', err: String(error) }; }
      }
      if (cmd === 'gh' && args[1] === 'create' && args[0] === 'pr') {
        body = args[args.indexOf('--body') + 1]!;
        return { ok: true, out: 'https://github.com/o/r/pull/1' };
      }
      return { ok: true, out: '' };
    };
    const result = makePrManager(run, () => ({ status: 'allow', reasons: [], warnings: [] })).upsertPr({
      branch, worktreePath: fixture.repo, title: 'proof', body: 'proof', base: 'origin/main', commitMessage: 'proof',
    });
    if (!result.ok) throw new Error(result.detail);
    const show = (path: string) => fixture.git(fixture.remote, ['show', branch + ':' + path]);
    if (manual) return { manual: body.includes('manual POLICY-CONSTANTS · src/prod.ts') && show('src/prod.ts').includes('MAX_WAIT_MS') };
    const pushed = show(file);
    const review = changedRules.ruleReviewFragmentPath(process.env.ELANOUS_REVIEW_WORK_ITEM || process.env.GITHUB_HEAD_REF || branch);
    return {
      repaired: !pushed.includes('await import') && pushed.includes("from './example.js'"),
      reported: body.includes('auto-fix') && body.includes('body-dynamic-import'),
      green: scanSource(pushed, file).length === 0 && changedRules.numericGuardViolations(pushed.split('\n')).length === 0,
      numeric: pushed.includes('// source: docs/example.md'),
      fragment: show(review).includes(file + '@sha256:' + new Bun.CryptoHasher('sha256').update(pushed).digest('hex')),
      fixture: show('src/fixtures/data.fixture.ts').includes('MAX_WAIT_MS') && show('src/data.fixture.ts').includes('./fixtures/'),
      clean: !body.includes('manual '),
      skipped: body.includes('skip'),
    };
  } finally { fixture.cleanup(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HAND-PRE-PR-RATCHET-LIGHT-PROOF',
  title: 'C1 E1 U1 — repair the test before the hand pushes and report unavailable checks',
  async run(ctx) {
    const observed = { ...observeHandPreflight(false), ...observeHandPreflight(true) };
    ctx.recorder.event('hand.preflight', observed);
    return Object.values(observed).every(Boolean) ? { ok: true }
      : { ok: false, reason: 'hand preflight mismatch', diff: JSON.stringify(observed) };
  },
}];
