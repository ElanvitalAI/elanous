import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SUPERVISOR_REQUEST_KINDS,
  buildCeoDecisionExit,
  buildOpMailExit,
  completeSupervisorRequest,
  createSupervisorRequest,
  decisionLedgerStatusToRequestState,
  defaultRequestTtlMs,
  listSupervisorRequests,
  respondSupervisorRequest,
  scanExpiredSupervisorRequests,
} from './requests.js';

describe('SUPERVISOR-REQ-INBOX (req/v1 6 kinds, TTL expiry scanner, OP/CEO exits)', () => {
  test('supports all 6 req/v1 kinds with §3 TTLs and enforces ask-repair evidence and refusal reason', async () => {
    expect(SUPERVISOR_REQUEST_KINDS).toEqual([
      'claim',
      'handoff',
      'ask-diagnose',
      'ask-repair',
      'escalate',
      'release',
    ]);
    expect(defaultRequestTtlMs('handoff')).toBe(5 * 60_000);
    expect(defaultRequestTtlMs('ask-diagnose')).toBe(10 * 60_000);
    expect(defaultRequestTtlMs('escalate')).toBe(15 * 60_000);
    expect(defaultRequestTtlMs('ask-repair')).toBe(30 * 60_000);

    const root = mkdtempSync(join(tmpdir(), 'sup-req-inbox-'));
    try {
      await expect(
        createSupervisorRequest(
          {
            kind: 'ask-repair',
            from: 'loop:run-doctor@1',
            to: 'loop:heal-loop@1',
            subject: { kind: 'run', id: 'run-42' },
            signalRef: 'run.stalled:run-42:stall',
            body: 'no evidence',
          },
          root,
        ),
      ).rejects.toThrow('evidenceRef');

      const created = await createSupervisorRequest(
        {
          reqId: 'req-repair-42',
          kind: 'ask-repair',
          from: 'loop:run-doctor@1',
          to: 'loop:heal-loop@1',
          subject: { kind: 'run', id: 'run-42' },
          signalRef: 'run.stalled:run-42:stall',
          body: 'stall-no-pr detected',
          evidenceRefs: ['logs/run-42.jsonl'],
          now: new Date('2026-12-02T01:00:00.000Z'),
        },
        root,
      );
      expect(created.schema).toBe('req/v1');
      expect(created.state).toBe('open');
      expect(created.deadline).toBe('2026-12-02T01:30:00.000Z');

      const accepted = await respondSupervisorRequest(
        'req-repair-42',
        { decision: 'accepted', now: new Date('2026-12-02T01:02:00.000Z') },
        root,
      );
      expect(accepted.state).toBe('accepted');

      const done = await completeSupervisorRequest(
        'req-repair-42',
        { receiptRef: 'receipts/heal-42.json', now: new Date('2026-12-02T01:10:00.000Z') },
        root,
      );
      expect(done.state).toBe('done');
      expect(done.receiptRef).toBe('receipts/heal-42.json');

      const handoff = await createSupervisorRequest(
        {
          reqId: 'req-handoff-1',
          kind: 'handoff',
          from: 'loop:rla@1',
          to: 'loop:macrophage@1',
          subject: { kind: 'release', id: '0.4.12' },
          signalRef: 'residue.found:0.4.12:stale',
          body: 'cleanup worktree residue',
          now: new Date('2026-12-02T01:00:00.000Z'),
        },
        root,
      );
      await expect(
        respondSupervisorRequest(handoff.reqId, { decision: 'refused' }, root),
      ).rejects.toThrow('reason');

      const refused = await respondSupervisorRequest(
        handoff.reqId,
        { decision: 'refused', reason: 'outside cleanup scope' },
        root,
      );
      expect(refused.state).toBe('refused');
      expect(refused.responseReason).toBe('outside cleanup scope');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('scans expired open requests past deadline and formats OP mail / CEO decision exits', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sup-req-expire-'));
    try {
      const toOp = await createSupervisorRequest(
        {
          reqId: 'req-op-escalate-1',
          kind: 'escalate',
          from: 'loop:silence-watch@1',
          to: 'seat:OP',
          subject: { kind: 'seat', id: 'HAND-A' },
          signalRef: 'seat.silent:HAND-A:15m',
          body: 'seat did not ack wake mail',
          evidenceRefs: ['mail/12345'],
          now: new Date('2026-12-02T02:00:00.000Z'),
        },
        root,
      );
      const toCeo = await createSupervisorRequest(
        {
          reqId: 'req-ceo-d3-1',
          kind: 'escalate',
          from: 'loop:rla@1',
          to: 'ceo',
          subject: { kind: 'release', id: '0.4.12' },
          signalRef: 'gate.failed:0.4.12:cut',
          body: 'cut hold decision required',
          evidenceRefs: ['gate/summary.json'],
          now: new Date('2026-12-02T02:00:00.000Z'),
        },
        root,
      );

      const opPayload = buildOpMailExit(toOp);
      expect(opPayload.to).toBe('OP');
      expect(opPayload.kind).toBe('req');
      expect(opPayload.originKey).toBe('req-op-escalate-1');

      const ceoPayload = buildCeoDecisionExit(toCeo);
      expect(ceoPayload.category).toBe('other');
      expect(ceoPayload.ref).toBe('req-ceo-d3-1');
      expect(ceoPayload.dueAt).toBe('2026-12-02T02:15:00.000Z');
      expect(decisionLedgerStatusToRequestState('decided')).toBe('accepted');
      expect(decisionLedgerStatusToRequestState('withdrawn')).toBe('refused');

      const beforeExpiry = await scanExpiredSupervisorRequests({
        stateRoot: root,
        now: new Date('2026-12-02T02:10:00.000Z'),
      });
      expect(beforeExpiry).toHaveLength(0);

      const expired = await scanExpiredSupervisorRequests({
        stateRoot: root,
        now: new Date('2026-12-02T02:20:00.000Z'),
      });
      expect(expired.map((item) => item.reqId).sort()).toEqual(['req-ceo-d3-1', 'req-op-escalate-1']);
      expect(listSupervisorRequests({ stateRoot: root, state: 'expired' })).toHaveLength(2);
      expect(listSupervisorRequests({ stateRoot: root, state: 'open' })).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
