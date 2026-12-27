import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, HEAD_NORMAL, isolateReviewState, OPTS } from './self-review-cli-test-fixture.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';

const state = isolateReviewState();
test('self review settles a clean response without an explicit coreClear', async () => {
  const body = ['## CONTRACT', '```yaml', 'contract: goal-contract@1',
    'core:', '  - {id: C1, claim: Save records, security4: none, proof: {kind: sim, ref: judge/EMPTY, status: exists}}',
    'edges:', '  - {id: E1, case: Empty ledger, expect: pinned, proof: {kind: sim, ref: judge/EMPTY, status: exists}}',
    '```'].join('\n');
  const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], findings: [], securityClear: true } });
  const gh = h.deps.gh;
  await runSelfReviewCliCommand(['60107'], { ...OPTS, json: true }, { ...h.deps,
    reviewScenePass: (pr, head) => ref => pr === 60107 && head === HEAD_NORMAL && ref === 'judge/EMPTY',
    gh: (args, timeout) => args[1] === 'view' && args[4]?.split(',').includes('title') ? { status: 0, stdout: JSON.stringify({ ...JSON.parse(gh(args, timeout).stdout), title: 'Save records', body }), stderr: '' } : gh(args, timeout) });
  const row = JSON.parse(readFileSync(join(state.root, 'review-results/pr-60107-0123456789ab.json'), 'utf8'));
  expect(row).toMatchObject({ coreClear: true, coreProofs: [{ id: 'C1', passed: true }] });
});

test('self review saves the contract proof and closes a proven must in round one', async () => {
  const body = ['## CONTRACT', '```yaml', 'contract: goal-contract@1',
    'core:', '  - {id: C1, claim: Save records, security4: none, proof: {kind: sim, ref: judge/EMPTY, status: exists}}',
    'edges:', '  - {id: E1, case: Empty ledger, expect: pinned, proof: {kind: sim, ref: judge/EMPTY, status: exists}}',
    '```'].join('\n');
  const h = harness({ review: { verdict: 'fail', reviewed: true, mustFix: ['Empty ledger'], shouldFix: [],
    findings: [{ class: 'core', text: 'Empty ledger' }], securityClear: true } });
  const gh = h.deps.gh;
  await runSelfReviewCliCommand(['60106'], { ...OPTS, json: true }, { ...h.deps,
    reviewScenePass: (pr, head) => ref => pr === 60106 && head === HEAD_NORMAL && ref === 'judge/EMPTY',
    gh: (args, timeout) => args[1] === 'view' && args[4]?.split(',').includes('title') ? { status: 0, stdout: JSON.stringify({ ...JSON.parse(gh(args, timeout).stdout), title: 'Save records', body }), stderr: '' } : gh(args, timeout) });
  expect(h.reviewInputs).toHaveLength(1);
  expect(h.reviewInputs[0]?.reviewScopeContract).toContain('judge/EMPTY');
  const row = JSON.parse(readFileSync(join(state.root, 'review-results/pr-60106-0123456789ab.json'), 'utf8'));
  expect(row).toMatchObject({ coreClear: true, securityClear: true, mustFix: [], shouldFix: [], edgeRecipes: [],
    coreProofs: [{ id: 'C1', passed: true, proof: { ref: 'judge/EMPTY' } }],
    findings: [{ class: 'edge', fixed: true, scene: 'judge/EMPTY', text: 'Empty ledger' }] });
});
