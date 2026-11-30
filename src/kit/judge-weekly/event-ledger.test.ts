import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendJudgeEvent,
  foldJudgeEvents,
  JUDGE_EVENT_SCHEMA,
  judgeEventsPath,
  readJudgeEventsLedger,
  validateJudgeEvent,
  type JudgeEvent,
} from './event-ledger.js';

const dirs: string[] = [];
const tempRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'judge-event-ledger-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ev = (over: Partial<JudgeEvent> & Pick<JudgeEvent, 'eventId' | 'eventType' | 'requestId' | 'occurredAt'>): JudgeEvent => ({
  schemaVersion: JUDGE_EVENT_SCHEMA,
  producer: 'judge-butler',
  cellId: 'CELL-1',
  ...over,
});

describe('judge-event-ledger validation & folding (#239555/#239557/#240138)', () => {
  test('folds valid lifecycle with retries, re-judgment rounds, out-of-order delivery, and idempotent retransmission', () => {
    const req1 = ev({ eventId: 'e-1', eventType: 'request', requestId: 'req-1', occurredAt: '2026-11-28T10:00:00.000Z', pr: 41001, head: 'abc1234' });
    const att1 = ev({ eventId: 'e-2', eventType: 'attempt', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-1', occurredAt: '2026-11-28T10:05:00.000Z' });
    const term1 = ev({ eventId: 'e-3', eventType: 'terminal', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-2', occurredAt: '2026-11-28T10:15:00.000Z', terminalState: 'failed', verdict: 'refused' });
    // Re-judgment under the same requestId with a new roundId
    const term2 = ev({ eventId: 'e-4', eventType: 'terminal', requestId: 'req-1', roundId: 'r-2', attemptId: 'a-1', occurredAt: '2026-11-28T10:25:00.000Z', terminalState: 'completed', verdict: 'green', evidenceRefs: ['receipt:41001'] });
    // Open pending request (no terminal yet)
    const req2 = ev({ eventId: 'e-5', eventType: 'request', requestId: 'req-2', occurredAt: '2026-11-28T11:00:00.000Z', scope: 'human', producer: 'JUD' });
    const att2 = ev({ eventId: 'e-6', eventType: 'attempt', requestId: 'req-2', roundId: 'r-1', attemptId: 'a-1', occurredAt: '2026-11-28T11:04:00.000Z', scope: 'human', producer: 'JUD' });

    // Deliver shuffled + duplicate retransmission of req1 and term2
    const folded = foldJudgeEvents([term2, att2, req1, term2, att1, req2, term1, req1]);
    expect(folded.status).toBe('ok');
    if (folded.status !== 'ok') return;

    expect(folded.events).toHaveLength(6);
    expect(folded.requests.size).toBe(2);

    const r1 = folded.requests.get('req-1')!;
    expect(r1.isPending).toBe(false);
    expect(r1.rounds.size).toBe(2);
    expect(r1.lastTerminalAtMs).toBe(Date.parse('2026-11-28T10:25:00.000Z'));

    const r2 = folded.requests.get('req-2')!;
    expect(r2.isPending).toBe(true);
    expect(r2.rounds.size).toBe(1);
    expect(r2.lastTerminalAtMs).toBeNull();
  });

  test('rejects conflicting eventId payload, duplicate round terminals, missing request, reused attemptId, and attempt after terminal', () => {
    const req = ev({ eventId: 'e-1', eventType: 'request', requestId: 'req-1', occurredAt: '2026-11-28T10:00:00.000Z' });
    const term = ev({ eventId: 'e-2', eventType: 'terminal', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-1', occurredAt: '2026-11-28T10:10:00.000Z', terminalState: 'completed' });

    // eventId conflict
    const conflict = foldJudgeEvents([req, { ...req, cellId: 'OTHER-CELL' }]);
    expect(conflict.status).toBe('invalid');
    if (conflict.status === 'invalid') expect(conflict.reason).toContain('eventId conflict');

    // multiple round terminals
    const dupTerm = foldJudgeEvents([
      req,
      term,
      ev({ eventId: 'e-3', eventType: 'terminal', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-2', occurredAt: '2026-11-28T10:12:00.000Z', terminalState: 'cancelled' }),
    ]);
    expect(dupTerm.status).toBe('invalid');
    if (dupTerm.status === 'invalid') expect(dupTerm.reason).toContain('multiple round terminals');

    // missing request
    const orphan = foldJudgeEvents([term]);
    expect(orphan.status).toBe('invalid');
    if (orphan.status === 'invalid') expect(orphan.reason).toContain('missing request');

    // reused attemptId within same (requestId, roundId)
    const reused = foldJudgeEvents([
      req,
      ev({ eventId: 'e-2', eventType: 'attempt', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-1', occurredAt: '2026-11-28T10:05:00.000Z' }),
      ev({ eventId: 'e-3', eventType: 'terminal', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-1', occurredAt: '2026-11-28T10:10:00.000Z', terminalState: 'completed' }),
    ]);
    expect(reused.status).toBe('invalid');
    if (reused.status === 'invalid') expect(reused.reason).toContain('attemptId reused');

    // attempt after terminal
    const late = foldJudgeEvents([
      req,
      term,
      ev({ eventId: 'e-3', eventType: 'attempt', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-2', occurredAt: '2026-11-28T10:15:00.000Z' }),
    ]);
    expect(late.status).toBe('invalid');
    if (late.status === 'invalid') expect(late.reason).toContain('attempt after terminal');

    // schema violation: request carrying roundId
    const badReq = validateJudgeEvent({ ...req, roundId: 'r-1' });
    expect(badReq.ok).toBe(false);
  });

  test('appendJudgeEvent enforces durable atomic terminal uniqueness and eventId idempotency on disk', () => {
    const root = tempRoot();
    const now = new Date('2026-11-30T12:00:00.000Z');
    const req = ev({ eventId: 'e-1', eventType: 'request', requestId: 'req-1', occurredAt: '2026-11-30T10:00:00.000Z' });
    const term1 = ev({ eventId: 'e-2', eventType: 'terminal', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-1', occurredAt: '2026-11-30T10:12:00.000Z', terminalState: 'completed', verdict: 'green' });
    const term2 = ev({ eventId: 'e-3', eventType: 'terminal', requestId: 'req-1', roundId: 'r-1', attemptId: 'a-2', occurredAt: '2026-11-30T10:15:00.000Z', terminalState: 'failed', verdict: 'red' });

    expect(appendJudgeEvent(root, req, { now })).toEqual({ status: 'appended' });
    expect(appendJudgeEvent(root, req, { now })).toEqual({ status: 'duplicate' });
    expect(appendJudgeEvent(root, { ...req, cellId: 'TAMPERED' }, { now })).toMatchObject({ status: 'rejected' });
    expect(appendJudgeEvent(root, term1, { now })).toEqual({ status: 'appended' });
    // Second terminal for the same (requestId, roundId) is rejected without mutating the ledger.
    const dup = appendJudgeEvent(root, term2, { now });
    expect(dup.status).toBe('rejected');

    const lines = readFileSync(judgeEventsPath(root), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    const read = readJudgeEventsLedger(root);
    expect(read.status).toBe('ok');
    if (read.status === 'ok') expect(read.rows).toHaveLength(2);
  });

  test('readJudgeEventsLedger distinguishes missing file from corrupt JSONL', () => {
    const root = tempRoot();
    expect(readJudgeEventsLedger(root)).toEqual({ status: 'missing' });

    appendJudgeEvent(root, ev({ eventId: 'e-1', eventType: 'request', requestId: 'req-1', occurredAt: '2026-11-30T10:00:00.000Z' }), { now: new Date('2026-11-30T12:00:00.000Z') });
    writeFileSync(judgeEventsPath(root), '{not-valid-json\n');
    const broken = readJudgeEventsLedger(root);
    expect(broken.status).toBe('error');
    if (broken.status === 'error') expect(broken.reason).toContain('invalid JSON');
  });
});
