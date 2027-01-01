import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMission } from '../fleet/fleet-relay-mission-yield.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-EMPTY-END-GOES-ON',
  title: 'A relayed body whose turn came back empty after a long command is asked to go on, not failed',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'relay-empty-end-'));
    try {
      ctx.recorder.step('empty-end');
      const ended = await runMission(join(root, 'empty-end'), 'empty-end');
      try {
        assert.equal(ended.status, 'completed', ended.error ?? 'status not completed');
        assert.deepEqual(ended.prompts, ['Your last turn ended without text. A command you started may have finished here after that, and its output did not reach you. Look at git status, run again what you still need in shorter commands, finish the work, commit, then answer.']);
        assert.equal(ended.facts.length, 1);
        assert.deepEqual(ended.facts[0], { missionId: ended.missionId, turns: 3, nudges: 1, reason: 'shipped' });
        assert.deepEqual(ended.shipments, [{ content: 'Hello', exactHead: true }]);
        assert.deepEqual(ended.shipRepos, [ended.gitDir]);
      } catch (failure) {
        return { ok: false, diff: `empty-end: ${String(failure).replace(/\s+/g, ' ')}` };
      }
      ctx.recorder.event('relay.empty-end', { mode: 'empty-end', turns: 3, nudges: 1, status: ended.status });

      ctx.recorder.step('empty-answer');
      const answered = await runMission(join(root, 'empty-answer'), 'empty-answer', 'The answer.');
      try {
        assert.deepEqual(answered.prompts, ['Your last turn ended without text. A command you started may have finished here after that, and its output did not reach you. Run again what you still need in shorter commands, then answer. Your answer is the result; nothing is committed.']);
        assert.deepEqual([answered.status, answered.receipt, answered.shipments.length], ['completed', 'The answer.', 0]);
      } catch (failure) {
        return { ok: false, diff: `empty-answer: ${String(failure).replace(/\s+/g, ' ')}` };
      }
      ctx.recorder.event('relay.empty-end', { mode: 'empty-answer', nudges: answered.prompts.length, status: answered.status });

      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
