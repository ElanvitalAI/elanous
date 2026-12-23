import assert from 'node:assert/strict';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { failureNumbers } from '../../../kit/failure-inbox/numbers.js';
import type { SimWorldScenario } from '../types.js';

const clean = 'nothing to commit, working tree clean';
const now = Date.parse('2026-12-22T00:00:00Z');
// Process lifecycle edges are N/A. These events only exercise inbox persistence and routing.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-IMMUNE-FAILURE-NOISE-SUPPRESS-PROOF',
    title: 'A clean working tree leaves an audit receipt without a recovery job',
    async run({ universeRoot: root }) {
      const receipt = await submitFailure(clean, { by: 'WATCH' }, root, now);
      assert.equal(receipt.verdict, 'SUPPRESSED');
      assert.equal(failures(root)[0]!.proof, 'Git working tree is clean');
      assert.equal((await sweepFailures(root, now)).eligible, 0);
      assert.equal(failureNumbers(root, now).closedPerHour, 0);
      assert.equal(failureNumbers(root, now).failure_close_p50_min, null);
      return { ok: true };
    },
  },
  {
    id: 'GOAL-IMMUNE-FAILURE-NOISE-SUPPRESS-PROOF-REPEAT',
    title: 'Concurrent no-op reports share one counted receipt per reference',
    async run({ universeRoot: root }) {
      const report = (ref: string) => submitFailure('Already up to date.', { ref }, root, now);
      const [a, b, c] = await Promise.all([report('one'), report('one'), report('two')]);
      assert.equal(a.id, b.id);
      assert.notEqual(a.id, c.id);
      assert.deepEqual(failures(root).map(r => [r.verdict, r.count]), [['SUPPRESSED', 2], ['SUPPRESSED', 1]]);
      assert.equal(failureNumbers(root, now).failure_duplicate_merge_rate, null);
      return { ok: true };
    },
  },
  {
    id: 'GOAL-IMMUNE-FAILURE-NOISE-SUPPRESS-PROOF-MIXED',
    title: 'A shared first line cannot hide evidence, a typed failure or a second diagnostic',
    async run({ universeRoot: root }) {
      const active = await submitFailure(clean + '\nfatal: missing object', {}, root, now);
      const noise = await submitFailure(clean, {}, root, now);
      assert.equal(noise.verdict, 'SUPPRESSED');
      assert.notEqual(noise.id, active.id);
      const real = await submitFailure(clean, { evidence: 'push rejected' }, root, now);
      assert.equal(real.id, active.id);
      assert.equal(real.status, 'new');
      assert.equal(real.count, 2);
      assert.equal((await submitFailure(clean, { kind: 'test' }, root, now)).status, 'new');
      assert.equal((await submitFailure(clean + ' but push failed', {}, root, now)).status, 'new');
      assert.equal((await submitFailure(clean, { ref: 'supply-refill' }, root, now)).status, 'new');
      assert.equal(failureNumbers(root, now).open, 4);
      return { ok: true };
    },
  },
];
