import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { smartRefresh } from '../../../kit/smart-merge/smart-refresh.js';
import { parseWorldRowsPolicy } from '../../../kit/res-organs/world-rows.js';
import { judgeActs, readActs, suspectDoor, worldRowsPolicyPath } from '../../../kit/res-organs/world-rows-live.js';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { BacklogVerdict } from '../../../kit/failure-inbox/backlog.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { add } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as reviewHoldProof } from './goal-resubmit-while-review-must-open-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-KIT-FAILURE-INBOX-2',
  title: 'Missing canonical recovery cell cannot be closed by another cell receipt',
  async run(ctx) {
    setElanousConfigDir(ctx.universeRoot, 'flag');
    try {
      const version = '0.4.23';
      const id = 'FU-RECOVERY-missing-canonical';
      add(version, { id, title: id, status: 'yellow', updatedAt: '2026-12-24T00:00:00.000Z', updatedBy: 'sim' });
      appendFileSync(join(ctx.universeRoot, 'failure-inbox.jsonl'), JSON.stringify({
        id: 'missing-canonical', line: 'incident', kind: 'loop', ref: 'incident', count: 1, submitted: 1,
        status: 'closed', closed: 2, proof: 'closed receipt', cell: 'CANONICAL-MISSING',
      }) + '\n');
      for (let n = 0; n < 2; n++) {
        const cli = spawnElanousSync([`--test=${ctx.universeRoot}`, '--config-dir', ctx.universeRoot,
          'fail', 'backlog-sweep', '--version', version], {
          stateDir: ctx.universeRoot, encoding: 'utf8', timeout: 45_000,
        });
        assert.equal(cli.status, 0, `backlog command failed: ${cli.stderr}`);
        const result = JSON.parse(cli.stdout.toString()) as BacklogVerdict[];
        assert.ok(Array.isArray(result), 'backlog command returned verdict rows');
        assert.equal(result.find(row => row.cell === id)?.verdict, 'repair', 'missing canonical verdict');
        assert.equal(listChecklist(version).items.find(cell => cell.id === id)?.status, 'yellow', 'missing canonical status');
      }
      const blocked = join(ctx.universeRoot, 'blocked-joint');
      mkdirSync(blocked, { recursive: true });
      writeFileSync(join(blocked, 'capacity'), 'blocked');
      const { policy, errors } = parseWorldRowsPolicy(readFileSync(worldRowsPolicyPath(), 'utf8'), { hq: ctx.universeRoot });
      assert.deepEqual(errors, []);
      assert.ok(policy);
      const at = '2026-12-21T12:00:00.000Z';
      const failure = suspectDoor(blocked, policy, { target: 'pipeline:lands_60m' }, () => ({ status: 0, out: '{"bottleneck":"review"}' }), at);
      assert.equal(failure.ok, false);
      const observedFailedAct = readActs(blocked).acts[0];
      assert.equal(observedFailedAct?.ok, false, 'joint ledger failure must be recorded as failed');
      assert.deepEqual(failure.failed, ['joint-ledger']);
      assert.equal(readActs(blocked).acts[0]?.ok, false, 'joint failure stored as failed');
      const outcomes = judgeActs(blocked, () => false, Date.parse(at) + 120_000, 1);
      assert.equal(outcomes[0]?.outcome, 'failed', 'joint failure judged failed');
      const git = new GitWorld({ 'registry.js': 'setup();\nend();\n', 'conflict.js': 'const t = 10;\n' }, ctx.universeRoot);
      try {
        const parent = git.onBranch('parent', { 'registry.js': 'setup();\nregister(x);\nend();\n' }, 'parent', 'main');
        const child = git.onBranch('child', { 'conflict.js': 'const t = 30;\n' }, 'child', 'parent');
        const main = git.squashLand('parent');
        const mainTip = git.onMain({ 'conflict.js': 'const t = 20;\n' });
        assert.notEqual(main, parent);
        let llmCalls = 0;
        const rebuilt = await smartRefresh({ repo: git.land, pr: 2, head: child, branch: 'child', parentHeads: [parent], lockDir: git.lockDir,
          llm: async () => { llmCalls++; return 'const t = 30;\nconst mainT = 20;\n'; } });
        assert.equal(llmCalls, 1, 'rebuild uses LLM resolution');
        assert.equal(rebuilt.result, 'rebuilt', 'squash child rebuilt');
        assert.equal('pushed' in rebuilt && rebuilt.pushed, true, 'squash child pushed');
        assert.deepEqual('resolved' in rebuilt ? rebuilt.resolved : [], [{ path: 'conflict.js', rule: 'llm' }]);
        assert.equal(git.show('child', 'registry.js'), 'setup();\nregister(x);\nend();');
        assert.equal(git.show('child', 'conflict.js'), 'const t = 30;\nconst mainT = 20;');
        const newHead = git.remoteHead('child');
        assert.notEqual(newHead, child);
        assert.equal(git.l(['rev-parse', `${newHead}^1`]), child);
        assert.equal(git.l(['rev-parse', `${newHead}^2`]), mainTip);
      } finally { git.dispose(); }
      const reviewOutcome = await reviewHoldProof[0]!.run(ctx);
      assert.equal(reviewOutcome.ok, true, `review handoff proof: ${JSON.stringify(reviewOutcome)}`);
      ctx.recorder.event('recovery.missing-canonical', { checked: true, reviewHandoff: true });
      return { ok: true };
    } finally { resetElanousConfigDir(); }
  },
}];
