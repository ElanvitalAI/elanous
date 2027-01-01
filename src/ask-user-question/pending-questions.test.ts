// Preservation + wiring: pending-question writes/removals go through assertNotTestWritingOps
// at the production entry points. Isolated-root behaviour stays in test/ask-user-question/.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TestOpsWriteRefusedError, setOpsRootsForTesting } from '../instance/test-write-guard.js';
import {
  addPendingQuestionWaiting,
  createPendingQuestion,
  pendingQuestionExpiryStatus,
  readPendingQuestionAnswer,
  readPendingQuestions,
  removePendingQuestion,
  removePendingQuestionAnswer,
  writePendingQuestion,
  writePendingQuestionAnswer,
} from './pending-questions.js';

let root = '';
let opsLike = '';
let isolated = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pending-questions-guard-'));
  opsLike = join(root, 'ops');
  isolated = join(root, 'isolated');
  mkdirSync(opsLike, { recursive: true });
  mkdirSync(isolated, { recursive: true });
  setOpsRootsForTesting([opsLike]);
});

afterEach(() => {
  setOpsRootsForTesting(null);
  rmSync(root, { recursive: true, force: true });
});

test('writeAtomicRecord / removePendingQuestion / removePendingQuestionAnswer refuse ops writes before mutation', () => {
  const question = createPendingQuestion('guard', { questions: [{ id: 'choice', header: 'Choice', question: 'Choose?', options: [{ label: 'A', description: 'A' }] }] });
  const answer = { id: 'guard', result: { answers: { choice: 'A' } } };
  const ops = { root: () => opsLike };
  const own = { root: () => isolated };
  expect(() => writePendingQuestion(question, ops)).toThrow(TestOpsWriteRefusedError);
  expect(() => writePendingQuestionAnswer(answer, ops)).toThrow(TestOpsWriteRefusedError);
  expect(() => removePendingQuestion('guard', ops)).toThrow(TestOpsWriteRefusedError);
  expect(() => removePendingQuestionAnswer('guard', ops)).toThrow(TestOpsWriteRefusedError);
  expect(existsSync(join(opsLike, 'ask-user-question'))).toBe(false);
  writePendingQuestion(question, own);
  writePendingQuestionAnswer(answer, own);
  expect(readPendingQuestions(own)).toEqual({ ok: true, questions: [question] });
  removePendingQuestionAnswer('guard', own);
  removePendingQuestion('guard', own);
  expect(readPendingQuestions(own)).toEqual({ ok: true, questions: [] });
});

test('file-surface pending question preserves four-question record, answer round-trip, and expiry status', () => {
  const nowMs = Date.parse('2026-12-30T10:00:00.000Z');
  const expiresAt = '2026-12-30T10:05:00.000Z';
  const own = { root: () => isolated, now: () => new Date(nowMs) };
  const question = createPendingQuestion(
    'app-build-4q',
    {
      questions: [
        { id: 'audience', header: 'Audience', question: 'Who will use it?', options: [{ label: 'Only me', description: 'Private' }, { label: 'People with the link', description: 'Shared' }], recommendedIndex: 1 },
        { id: 'storage', header: 'Storage', question: 'What will be stored?', options: [{ label: 'Nothing', description: 'Stateless' }, { label: 'Records such as bookings or lists', description: 'DB' }], recommendedIndex: 1 },
        { id: 'money', header: 'Payments', question: 'Will you take payments?', options: [{ label: 'No', description: 'Free' }, { label: 'Yes, starting with test payments', description: 'Stripe' }], recommendedIndex: 0 },
        { id: 'availability', header: 'Uptime', question: 'Must it be open when the computer is off?', options: [{ label: 'Only while it is on', description: 'Local' }, { label: 'Always', description: 'Cloud' }], recommendedIndex: 0 },
      ],
    },
    'session-1',
    own,
    { surface: 'file', delivery: 'file', expiresAt },
    { testOrigin: true },
  );

  writePendingQuestion(question, own);
  const listed = readPendingQuestions(own);
  expect(listed).toEqual({ ok: true, questions: [question] });
  const observed = addPendingQuestionWaiting(listed, nowMs + 10_000);
  expect(observed.ok).toBe(true);
  if (observed.ok) {
    expect(observed.questions[0]?.waitingMs).toBe(10_000);
    expect(observed.questions[0]?.expiryStatus).toBe('active');
  }
  expect(pendingQuestionExpiryStatus(expiresAt, Date.parse(expiresAt))).toBe('expired');

  const answer = {
    id: 'app-build-4q',
    result: {
      answers: {
        audience: 'People with the link',
        storage: 'Records such as bookings or lists',
        money: 'No',
        availability: 'Always',
      },
    },
  };
  writePendingQuestionAnswer(answer, own);
  expect(readPendingQuestionAnswer('app-build-4q', own)).toEqual({ ok: true, answer });

  removePendingQuestionAnswer('app-build-4q', own);
  removePendingQuestion('app-build-4q', own);
  expect(readPendingQuestionAnswer('app-build-4q', own)).toEqual({ ok: true, answer: null });
  expect(readPendingQuestions(own)).toEqual({ ok: true, questions: [] });
});
