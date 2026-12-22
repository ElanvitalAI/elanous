import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ONE-TURN-ZERO-COMMIT-FAIL',
  title: 'One-turn zero-commit missions persist as failed',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const ledger = join(ctx.universeRoot, 'ledger');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: process.env });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git('init');
    git('config', 'user.name', 'Simulation');
    git('config', 'user.email', 'simulation@example.invalid');
    git('commit', '--allow-empty', '-m', 'baseline');
    const base = git('rev-parse', 'HEAD');
    const store = createMissionOutStore(ledger);
    const create = (name: string) => store.create({
      agent: 'codex', prompt: 'Implement the synthetic cell and commit the change.', cwd: repo,
      outputPath: join(ctx.universeRoot, `${name}.tmp`),
      targetOutputPath: join(ctx.universeRoot, `${name}.md`),
    });
    // Only the agent is fake: the worker, git progress probe, and durable result store are real.
    // Two seeds cover an answer-only turn and a turn that also leaves an uncommitted edit.
    const emptyTurn = (attempt: { outputPath: string }) => {
      if (ctx.seed % 2 === 0) writeFileSync(join(repo, 'change.txt'), 'uncommitted change');
      writeFileSync(attempt.outputPath, 'Task completed.');
      return { code: 0, turns: 1, items: 1 };
    };
    for (const doneReply of [false, true]) {
      const failed = create(doneReply ? 'submitted-answer' : 'answer-only');
      await runMissionOutWorker(ledger, failed.missionId, async attempt => {
        const result = emptyTurn(attempt);
        if (doneReply) await store.reply(failed.missionId, 'Task completed.', true);
        return result;
      }, { bodyOrder: first => doneReply ? [first, 'claude'] : [first] });
      const row = createMissionOutStore(ledger).read(failed.missionId);
      assert.equal(git('rev-list', '--count', `${base}..HEAD`), '0');
      assert.equal(row?.status, 'failed');
      assert.deepEqual(row?.tried?.map(t => [t.class, t.code, t.output]), [['no-progress', 1, true]]);
      assert.match(row?.error ?? '', /without a commit/);
      assert.equal(existsSync(failed.targetOutputPath), false);
      ctx.recorder.event('mission.result', { doneReply, status: row?.status, tried: row?.tried });
    }
    // A replacement body must make a real commit before completion is accepted.
    const recovered = create('recovered');
    const calls: string[] = [];
    await runMissionOutWorker(ledger, recovered.missionId, async attempt => {
      calls.push(attempt.agent);
      if (calls.length === 1) return emptyTurn(attempt);
      assert.equal(existsSync(attempt.outputPath), false);
      writeFileSync(join(repo, 'change.txt'), 'committed implementation');
      git('add', 'change.txt');
      git('commit', '-m', 'synthetic implementation');
      writeFileSync(attempt.outputPath, 'Committed the implementation.');
      return { code: 0, turns: 1, items: 1 };
    }, { bodyOrder: () => ['codex', 'claude'] });
    const row = createMissionOutStore(ledger).read(recovered.missionId);
    assert.deepEqual(calls, ['codex', 'claude']);
    assert.equal(git('rev-list', '--count', `${base}..HEAD`), '1');
    assert.equal(row?.status, 'completed');
    assert.deepEqual(row?.tried?.map(t => t.class), ['no-progress', 'completed']);
    assert.equal(existsSync(recovered.targetOutputPath), true);
    ctx.recorder.event('mission.recovery', { status: row?.status, tried: row?.tried });
    return { ok: true };
  },
}];
