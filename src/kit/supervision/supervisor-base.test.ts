import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SupervisorBase,
  type SupervisorHitlCeoDecision,
  type SupervisorHitlOpNotice,
} from './supervisor-base.js';

describe('SUPERVISOR-BASE (S5 shared signal, request inbox/outbox, expiry scanner, fenced claim, HITL exits)', () => {
  test('inherits signal emission with dedupe folding, inbox/outbox messaging, and TTL expiry scanning', () => {
    const root = mkdtempSync(join(tmpdir(), 'sup-base-comms-'));
    let clock = Date.parse('2026-12-02T01:00:00.000Z');
    try {
      const doctor = new SupervisorBase({
        definition: { ref: 'loop:run-doctor@1', role: 'observer', authority: ['diagnose'] },
        stateRoot: root,
        now: () => clock,
      });
      const healer = new SupervisorBase({
        definition: { ref: 'loop:heal-loop@1', role: 'primary', authority: ['repair', 'hitl'] },
        stateRoot: root,
        now: () => clock,
      });

      const sig1 = doctor.emitSignal({
        type: 'run.stalled',
        subject: { kind: 'run', id: 'run-99' },
        severity: 'warn',
        evidenceRef: 'logs/run-99.log',
      });
      expect(sig1.folded).toBe(false);
      expect(sig1.signal.count).toBe(1);

      clock += 10 * 60_000;
      const sig2 = doctor.emitSignal({
        type: 'run.stalled',
        subject: { kind: 'run', id: 'run-99' },
        severity: 'red',
        evidenceRef: 'logs/run-99-2.log',
      });
      expect(sig2.folded).toBe(true);
      expect(sig2.signal.count).toBe(2);

      const req = doctor.sendRequest({
        reqId: 'req-99',
        kind: 'ask-repair',
        to: 'loop:heal-loop@1',
        subject: { kind: 'run', id: 'run-99' },
        signalRef: sig2.signal.dedupeKey,
        body: 'stall-no-pr',
        evidenceRefs: ['logs/run-99-2.log'],
      });
      expect(doctor.listRequests('outbox', 'open')).toHaveLength(1);
      expect(healer.listRequests('inbox', 'open').map((r) => r.reqId)).toEqual(['req-99']);

      const accepted = healer.respondRequest(req.reqId, 'accepted');
      expect(accepted.state).toBe('accepted');

      // Open request past TTL expires cleanly via shared scanner.
      doctor.sendRequest({
        reqId: 'req-expire-me',
        kind: 'handoff',
        to: 'loop:heal-loop@1',
        subject: { kind: 'run', id: 'run-100' },
        signalRef: 'run.stalled:run-100:default',
        body: 'handoff check',
      });
      clock += 20 * 60_000;
      const expired = healer.scanExpiredRequests();
      expect(expired.map((r) => r.reqId)).toEqual(['req-expire-me']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('enforces fenced claim execution, authority checks, and OP/CEO HITL exits', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sup-base-fence-'));
    let clock = Date.parse('2026-12-02T02:00:00.000Z');
    const opNotices: SupervisorHitlOpNotice[] = [];
    const ceoDecisions: SupervisorHitlCeoDecision[] = [];
    try {
      const primary = new SupervisorBase({
        definition: {
          ref: 'loop:heal-loop@1',
          role: 'primary',
          authority: ['repair', 'hitl'],
          ownerOrder: ['loop:heal-loop@1', 'loop:rla@1'],
        },
        stateRoot: root,
        now: () => clock,
        onOpEscalation: (n) => { opNotices.push(n); },
        onCeoEscalation: (d) => { ceoDecisions.push(d); },
      });
      const observer = new SupervisorBase({
        definition: {
          ref: 'loop:run-doctor@1',
          role: 'observer',
          authority: ['diagnose'],
        },
        stateRoot: root,
        now: () => clock,
      });

      await expect(
        observer.runFenced({ incidentId: 'inc-1', requiredAuthority: 'repair' }, () => 'nope'),
      ).rejects.toThrow("lacks required authority 'repair'");

      const ran = await primary.runFenced(
        { incidentId: 'inc-1', requiredAuthority: 'repair', completeWhen: () => true },
        (claim) => `repaired:${claim.ownerLoopRef}`,
      );
      expect(ran.ok).toBe(true);
      if (ran.ok) expect(ran.value).toBe('repaired:loop:heal-loop@1');

      // Completed incident denies a duplicate claim.
      const duplicate = await primary.runFenced({ incidentId: 'inc-1' }, () => 'again');
      expect(duplicate.ok).toBe(false);

      const op = await primary.escalateToOp({
        reqId: 'req-op-1',
        subject: { kind: 'run', id: 'run-77' },
        signalRef: 'run.failed:run-77:default',
        body: 'repair exhausted',
        evidenceRefs: ['receipt/77.json'],
      });
      expect(op.notice.originKey).toBe('req-op-1');
      expect(opNotices).toHaveLength(1);

      const ceo = await primary.escalateToCeo({
        reqId: 'req-ceo-1',
        subject: { kind: 'release', id: '0.4.12' },
        signalRef: 'gate.failed:0.4.12:cut',
        title: 'Cut waiver needed',
        body: 'D3 gate decision',
      });
      expect(ceo.decision.ref).toBe('req-ceo-1');
      expect(ceoDecisions).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
