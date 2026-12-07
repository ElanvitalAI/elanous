import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerLessonCommands } from '../../../cli/lesson-cli.js';
import { clauseCount } from '../../../knowhow/clauses.js';
import { LessonLedger } from '../../../lessons/lesson-ledger.js';
import { readPromotedKnowhowClauses, runLearnKnowhowNode } from '../../../loop-agent/v3/learn-knowhow-node.js';

export function replayLessonPromotion(record: (result: ReturnType<typeof runLearnKnowhowNode>) => void): void {
  const stateDir = mkdtempSync(join(tmpdir(), 'lesson-ladder-'));
  const now = () => new Date('2026-12-03T00:00:00Z');
  try {
    const ledger = new LessonLedger({ stateDir, now });
    for (const id of ['invalid-record', 'contextual-advice']) {
      ledger.add({ id, incident: id, cause: 'Repeated synthetic failure', remedy: 'Prevent the next failure',
        owner: 'sim', source: 'event-1', disproof: 'Synthetic invalid record is rejected' });
      ledger.recur(id, { source: 'event-2', by: 'sim' });
    }
    const run = () => {
      const result = runLearnKnowhowNode({ stateDir, now });
      record(result);
      return result;
    };
    assert.deepEqual(run().checks, []);
    for (const id of ['invalid-record', 'contextual-advice']) {
      ledger.recur(id, { source: 'event-3', by: 'sim' });
    }
    assert.deepEqual(run().checks, [
      { lessonId: 'contextual-advice', rung: 'structure' },
      { lessonId: 'invalid-record', rung: 'structure' },
    ]);
    assert.equal(clauseCount(stateDir), 0);
    assert.throws(() => ledger.promoteToKnowhow('invalid-record', { by: 'sim' }), /Assess structure/);
    assert.throws(() => ledger.ruleOutPromotionCheck('contextual-advice', {
      rung: 'test', reason: 'Cannot assert a contextual judgment', by: 'sim',
    }), /Assess structure first/);

    const cli = new Command();
    registerLessonCommands(cli, { stateDir, now }, { log: () => {} });
    const ruleOut = (rung: string, reason: string) => cli.parse(
      ['lesson', 'rule-out-check', 'contextual-advice', '--rung', rung, '--reason', reason, '--by', 'sim'],
      { from: 'user' },
    );
    cli.parse(['lesson', 'promote', 'invalid-record', '--rule', 'synthetic/schema', '--by', 'sim'], { from: 'user' });
    assert.deepEqual(run().checks, [{ lessonId: 'contextual-advice', rung: 'structure' }]);
    ruleOut('structure', 'The decision depends on context outside the record');
    assert.deepEqual(run().checks, [{ lessonId: 'contextual-advice', rung: 'ratchet-or-lint' }]);
    ruleOut('ratchet-or-lint', 'No static signal identifies the cases');
    assert.deepEqual(run().checks, [{ lessonId: 'contextual-advice', rung: 'test' }]);
    ruleOut('test', 'No deterministic oracle exists for the judgment');
    assert.deepEqual(runLearnKnowhowNode({ stateDir, now, dryRun: true }).eligible,
      [{ lessonId: 'contextual-advice', occurrences: 3 }]);
    assert.equal(clauseCount(stateDir), 0);
    assert.equal(run().promoted, 1);
    assert.equal(run().promoted, 0);
    assert.deepEqual(readPromotedKnowhowClauses(stateDir).map(clause => clause.lessonId), ['contextual-advice']);
    assert.equal(ledger.get('invalid-record').enforced_by, 'synthetic/schema');
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-LESSON-TO-CHECK-LADDER',
  title: 'Recurring lessons use stronger checks before pack advice',
  async run(ctx) {
    try {
      replayLessonPromotion(result => ctx.recorder.event('lesson-promotion.evaluated', { ...result }));
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Lesson promotion diverged from the expected sequence', diff: String(error) };
    }
  },
}];
