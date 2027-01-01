// LAND-REPAIR-60379-1 — exercise the shipped ignore rules through Git.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { changedRules, parseSources } from '../../../../scripts/ratchets/changed-rules.js';
import { resolve, join } from 'node:path';
import { bundledPwaSrcImports } from '../../../self-implement/pwa-import-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'LAND-REPAIR-60379-C2',
  title: 'Ignore rules and PWA side-effect crossings remain covered',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'ignore-proof');
    mkdirSync(dir, { recursive: true });
    const init = Bun.spawnSync(['git', 'init', '-q', dir]);
    if (init.exitCode !== 0) return simWorldFailure('Could not initialize disposable repository');
    copyFileSync(resolve(import.meta.dir, '../../../../.gitignore'), join(dir, '.gitignore'));
    const cases: [string, number][] = [
      ['graph-runs/run.json', 0],
      ['nested/.elanous-test/auth.json.backup', 0],
      ['nested/.elanous/config.json', 0],
      ['nested/.elanous/secrets.json', 0],
      ['nested/state.json.kept', 0],
      ['nested/state.json.unreadable-1', 0],
      ['nested/ordinary.json', 1],
    ];
    for (const [path, expected] of cases) {
      const result = Bun.spawnSync(['git', '-c', 'core.excludesFile=/dev/null', '-C', dir, 'check-ignore', '-q', '--no-index', path]);
      ctx.recorder.event('ignore.decision', { path, status: result.exitCode });
      if (result.exitCode !== expected) return simWorldFailure(`Unexpected ignore decision for ${path}: ${result.exitCode}`);
    }
    const root = join(ctx.universeRoot, 'pwa-proof');
    mkdirSync(join(root, 'apps/pwa/src'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    if (bundledPwaSrcImports(root).length !== 0) return simWorldFailure('Empty PWA graph was not empty');
    writeFileSync(join(root, 'apps/pwa/src/entry.ts'), "import '../../../src/effect.js';\n");
    writeFileSync(join(root, 'src/effect.ts'), 'export {};\n');
    const expected = JSON.stringify([{ file: 'apps/pwa/src/entry.ts', specifier: '../../../src/effect.js' }]);
    if (JSON.stringify(bundledPwaSrcImports(root)) !== expected) return simWorldFailure('Direct side-effect crossing was not reported');
    if (JSON.stringify(bundledPwaSrcImports(root)) !== expected) return simWorldFailure('Repeated sweep changed its result');
    const repo = resolve(import.meta.dir, '../../../..');
    const source = 'test/pwa-cross-boundary-imports.test.ts';
    const review = '.rules/reviews/LAND-REPAIR-60379.md';
    const rule = '.rules/20-repo/pwa-build-and-deploy.md';
    const body = readFileSync(join(repo, source), 'utf8');
    const marker = "it('reports a direct side-effect crossing consistently and leaves an empty graph empty'";
    const split = body.indexOf(marker);
    if (split < 0 || createHash('sha256').update(body.slice(0, split)).digest('hex') !== '5d7c958280ba94dcfc2407ea5c11b1f4bde127ffb015827aeb43d29018d14af8') {
      return simWorldFailure('Existing PWA test lines changed or the new regression is absent');
    }
    const hash = `sha256:${createHash('sha256').update(body).digest('hex')}`;
    const reviewText = readFileSync(join(repo, review), 'utf8');
    const rules = [{ path: rule, sources: parseSources(readFileSync(join(repo, rule), 'utf8')) }];
    const changed = new Set([source, review]);
    const hashes = new Map([[source, hash]]);
    if (JSON.stringify(changedRules.unreviewedRules(rules, changed, review, reviewText, hashes)) !== '[]') {
      return simWorldFailure('PWA source lacks its work-item review');
    }
    if (JSON.stringify(changedRules.unreviewedRules(rules, changed, review, '', hashes)) !== JSON.stringify([`${review}: ${rule}`])) {
      return simWorldFailure('Missing review did not fail closed');
    }
    const prReview = changedRules.ruleReviewFragmentPath('capsule/land-repair-60379-2-119546');
    const prReviewText = readFileSync(join(repo, prReview), 'utf8');
    const prChanged = new Set([source, prReview]);
    if (changedRules.unreviewedRules(rules, prChanged, prReview, prReviewText, hashes).length !== 0) {
      return simWorldFailure('PR work-item review does not match the PWA source');
    }
    if (JSON.stringify(changedRules.unreviewedRules(rules, prChanged, prReview, '', hashes)) !== JSON.stringify([`${prReview}: ${rule}`])) {
      return simWorldFailure('Missing PR work-item review did not fail closed');
    }
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'GOAL-LAND-REPAIR-66779-PROOF' },
];
