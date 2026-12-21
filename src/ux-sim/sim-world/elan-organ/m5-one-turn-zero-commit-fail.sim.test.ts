import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';

// One scene, two seeds: an answer-only turn and an uncommitted edit turn.
// The real worker probes a real isolated git repository and persists the terminal row.
for (const seed of [0, 1]) {
  test(`M5-ONE-TURN-ZERO-COMMIT-FAIL seed ${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'm5-empty-turn-'));
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    try {
      git('init');
      git('config', 'user.name', 'Simulation');
      git('config', 'user.email', 'simulation@example.invalid');
      git('commit', '--allow-empty', '-m', 'baseline');
      const base = git('rev-parse', 'HEAD');
      const store = createMissionOutStore(join(root, 'ledger'));
      const create = (name: string) => store.create({
        agent: 'codex', prompt: 'Implement the synthetic cell and commit the change.', cwd: root,
        outputPath: join(root, `${name}.tmp`), targetOutputPath: join(root, `${name}.md`),
      });
      const emptyTurn = async (attempt: { outputPath: string }) => {
        if (seed) writeFileSync(join(root, 'change.txt'), 'uncommitted change');
        writeFileSync(attempt.outputPath, 'Task completed.');
        return { code: 0, turns: 1, items: 1 };
      };
      // The last body cannot publish a false completion, including a pre-submitted done reply.
      const failed = create('failed');
      await runMissionOutWorker(join(root, 'ledger'), failed.missionId, async attempt => {
        const result = await emptyTurn(attempt);
        await store.reply(failed.missionId, 'Task completed.', true);
        return result;
      }, { bodyOrder: first => seed ? [first, 'claude'] : [first] });
      expect(git('rev-parse', 'HEAD')).toBe(base);
      expect(store.read(failed.missionId)).toMatchObject({
        status: 'failed', tried: [{ class: 'no-progress', code: 1, output: true }],
      });
      expect(store.read(failed.missionId)?.error).toContain('without a commit');
      expect(existsSync(failed.targetOutputPath)).toBe(false);

      // A new lease can rotate to a second body, whose actual commit permits completion.
      const recovered = create('recovered');
      const calls: string[] = [];
      await runMissionOutWorker(join(root, 'ledger'), recovered.missionId, async attempt => {
        calls.push(attempt.agent);
        if (calls.length === 1) return emptyTurn(attempt);
        expect(existsSync(attempt.outputPath)).toBe(false);
        writeFileSync(join(root, 'change.txt'), `committed change ${seed}`);
        git('add', 'change.txt');
        git('commit', '-m', 'synthetic implementation');
        writeFileSync(attempt.outputPath, 'Committed the implementation.');
        return { code: 0, turns: 1, items: 1 };
      }, { bodyOrder: () => ['codex', 'claude'] });
      expect(calls).toEqual(['codex', 'claude']);
      expect(git('rev-list', '--count', `${base}..HEAD`)).toBe('1');
      expect(store.read(recovered.missionId)).toMatchObject({
        status: 'completed', tried: [{ class: 'no-progress' }, { class: 'completed' }],
      });
      expect(existsSync(recovered.targetOutputPath)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
}
