// CLEAR-FU-46152 — PR #46152 follow-up on main.
// Hold-time cap and three-process contention stay with DECISIONS-DECIDE-LOCK-HOLD.
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPendingQuestion, writePendingQuestion, writePendingQuestionAnswer } from '../../../ask-user-question/pending-questions.js';
import { DecisionLedger, type RaiseInput } from '../../../decisions/decision-ledger.js';
import { readDecisionFence } from '../../../kit/decision-fence/index.js';

const versions = () => ({ released: '0.2.5', dev: '0.2.6-dev.0', codename: 'test' });
const base: RaiseInput = {
  title: 'Publish?', category: 'publish',
  scqa: { s: 'Draft ready.', c: 'Publishing is irreversible.' },
  options: [{ key: 'a', label: 'Publish', consequence: 'Public' }, { key: 'b', label: 'Hold', consequence: 'Delayed' }],
  recommendation: { option: 'b', why: 'Review first' },
  raisedBy: { agent: 'codex', track: 'UX' },
};

test('three re-entering decisions keep commit order, epoch order, and unlocked delivery', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'clear-fu-46152-'));
  const questionIds = ['auq:aa1:abcde', 'auq:aa2:abcde', 'auq:aa3:abcde'];
  try {
    for (const id of questionIds) {
      writePendingQuestion(createPendingQuestion(id, { questions: [{ id: 'scope', header: 'Scope', question: 'Choose.', options: [
        { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
      ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
    }
    const noticeLocks: boolean[] = [];
    const answerLocks: boolean[] = [];
    const busLocks: boolean[] = [];
    let others: string[] = [];
    let store: DecisionLedger;
    store = new DecisionLedger({
      stateDir, now: () => new Date('2026-10-01T01:00:00Z'), resolveVersion: versions,
      pointToBus: () => {
        busLocks.push(existsSync(`${store.path}.lock`));
        if (busLocks.length === 1) for (const id of others) store.decideWithDelivery(id, 'a', { kind: 'human' });
      },
      postDecisionNotice: () => {
        noticeLocks.push(existsSync(`${store.path}.lock`));
        return noticeLocks.length;
      },
      writeAnswer: (answer, deps) => {
        answerLocks.push(existsSync(`${store.path}.lock`));
        writePendingQuestionAnswer(answer, deps);
      },
    });
    const ids = questionIds.map(questionId => store.raise({ ...base, resume: { questionId } }).id);
    others = ids.slice(1);
    const result = store.decideWithDelivery(ids[0]!, 'a', { kind: 'human' });
    const commits = readFileSync(store.path, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { type: string; id?: string })
      .filter((event): event is { type: string; id: string } => event.type === 'decided' && typeof event.id === 'string')
      .map(event => event.id);
    const epochs = readDecisionFence(stateDir).history.map(record => record.decisionId);
    expect(result.notice).toEqual({ status: 'sent', seat: 'UX', messageId: 3 });
    expect(noticeLocks).toEqual([false, false, false]);
    expect(busLocks).toEqual([false, false, false]);
    expect(answerLocks).toEqual([false, false, false]);
    expect(commits).toEqual(ids);
    expect(epochs).toEqual(commits);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
