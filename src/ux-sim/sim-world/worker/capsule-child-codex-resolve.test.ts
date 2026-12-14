import { expect, test } from 'bun:test';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { lintStage } from '../../../kit/principles-lint/index.js';
import { runCapsuleResolverFixture } from './capsule-child-codex-resolve.js';

test.each([
  'CAPSULE-CHILD-CODEX-RESOLVE',
  'CAPSULE-CHILD-CODEX-RESOLVE-EDGES',
  'CAPSULE-CHILD-CODEX-RESOLVE-EVENT',
])('runs the capsule resolver proof for %s', async (id) => {
  expect(await runCapsuleResolverFixture(id)).toEqual({ ok: true });
}, 30_000);

test('launch contract recognizes the capsule scenes and their production entry points', () => {
  const id = 'CAPSULE-CHILD-CODEX-RESOLVE';
  const proof = (suffix = '') => ({ kind: 'sim', ref: `worker/${id}${suffix}`, status: 'new', driver: 'real' });
  const result = lintStage('launch', {
    id, subject: 'goal', evidenceTags: [],
    targetPaths: [
      'src/oauth/codex-owner-mirror.ts',
      'src/agent/identity-env.ts',
      'src/self-implement/seams.ts',
      'src/cli/universe-flags.ts',
      'src/cli/llm-mode-flag.ts',
    ],
    contract: parseGoalContract({
      contract: 'goal-contract@1',
      sim: { device: 'worker', status: 'exists' },
      core: [{ id: 'C1', claim: 'A fleet implement capsule consumes the read-only owner mirror', security4: 'secret', proof: proof() }],
      edges: [{ id: 'E1', case: 'Stale fallback and fake-universe isolation', expect: 'fixed', proof: proof('-EDGES') }],
      universe: [{ id: 'U1', universe: 'test', event: 'Boot the tree CLI with the spawned capsule identity', proof: proof('-EVENT') }],
      proof_budget: { scenes_max: 3, seeds: 3 },
    }),
  });
  expect(result.findings.filter(row => row.level === 'refuse')).toEqual([]);
});
