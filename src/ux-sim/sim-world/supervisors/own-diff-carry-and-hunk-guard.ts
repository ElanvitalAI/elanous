import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { guard } from '../../../kit/smart-merge/api.js';
import type { SimWorldScenario } from '../types.js';

export function withOwnDiffFixture<T>(root: string, run: (fixture: {
  repo: string; base: string; old: string; main: string; merged: string; lost: string; absorbed: string; conflictingMain: string; combined: string; partialLoss: string;
}) => T): T {
  const repo = mkdtempSync(join(root, 'own-diff-'));
  try {
    const git = gitAt(repo);
    const checked = (...args: string[]) => {
      const result = git(args);
      if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
      return result.stdout.trim();
    };
    checked('init', '-q');
    checked('config', 'user.name', 'Fixture');
    checked('config', 'user.email', 'fixture@example.invalid');
    const commit = (neighbor: string, condition: string, ...parents: string[]) => {
      writeFileSync(join(repo, 'hot.ts'), `// ${neighbor}\nif (${condition}) complete();\n`);
      checked('add', 'hot.ts');
      return checked('commit-tree', checked('write-tree'), ...parents.flatMap(parent => ['-p', parent]), '-m', condition);
    };
    const base = commit('old context', 'files');
    // Eight independent PR files remain even if the ninth (hot.ts) disappears from the own diff.
    for (const suffix of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
      writeFileSync(join(repo, `own-${suffix}.ts`), 'export {};\n');
      checked('add', `own-${suffix}.ts`);
    }
    const old = commit('old context', 'files && doneCriterion', base);
    checked('read-tree', base);
    const main = commit('main context', 'files', base);
    checked('read-tree', old);
    const merged = commit('main context', 'files && doneCriterion', old, main);
    const absorbed = commit('main context', 'files && doneCriterion', main);
    checked('read-tree', main);
    const conflictingMain = commit('main context', 'files.length', main);
    checked('read-tree', old);
    const lost = commit('main context', 'files.length', old, conflictingMain);
    const combined = commit('main context', 'files.length && doneCriterion', old, conflictingMain);
    const partialLoss = commit('main context\n// unrelated edit', 'files.length', old, conflictingMain);
    return run({ repo, base, old, main, merged, lost, absorbed, conflictingMain, combined, partialLoss });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

export function fixtureAdmissions(repo: string, main: string, old: string, head: string) {
  const identity = createReceiptIdentity({
    git: gitAt(repo), policy: () => ({ ...loadReceiptIdentityPolicy(LAND_REVIEW_HOLD_POLICY_FILE), mainRef: main }),
  });
  const policy = loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE);
  const review = (verdict: 'pass' | 'fail') => reviewAdmission({
    pr: 46385, head, title: 'Preserve completion condition', labels: [], files: ['hot.ts'], landHold: null,
    now: Date.parse('2026-12-14T12:00:00Z'), pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: policy.minCandidates }, waivers: [],
    reviews: [{
      head: old, verdict, reviewer: 'fixture-reviewer', at: '2026-12-14T12:00:00Z', security: 0,
      proof: { findings: [{ text: 'completion condition', class: 'core' }] }, settled: verdict === 'pass',
    }],
    carries: (kind, from) => identity.carries(kind, from, head),
  }, policy);
  return { pass: review('pass'), fail: review('fail') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWN-DIFF-CARRY-AND-HUNK-GUARD',
  title: 'Carry classified reviews across a main merge and refuse lost PR lines',
  async run({ recorder, universeRoot }) {
    return withOwnDiffFixture(universeRoot, ({ repo, base, old, main, merged, lost, absorbed, conflictingMain, combined }) => {
      const kept = fixtureAdmissions(repo, main, old, merged);
      const changed = fixtureAdmissions(repo, main, old, lost).pass;
      const options = { ownBase: base, ownHead: old };
      const dropped = guard(repo, { ...options, mainRef: conflictingMain, result: lost });
      const absorbedResult = guard(repo, { ...options, mainRef: absorbed, result: absorbed });
      const resolved = guard(repo, { ...options, mainRef: conflictingMain, result: combined });
      const evidence = { kept, changed, dropped, absorbed: absorbedResult, resolved };
      recorder.event('own-diff-and-guard', evidence);
      return kept.pass.admit && kept.pass.via === 'carried' && kept.pass.carried?.via === 'own-change-lines'
        && !kept.fail.admit && kept.fail.cls === 'review-fail' && kept.fail.carried?.via === 'own-change-lines'
        && !changed.admit && changed.cls === 'review-required'
        && !dropped.ok && dropped.card?.includes('own-hunk-lost: hot.ts:1') && absorbedResult.ok && resolved.ok
        ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
    });
  },
}];
