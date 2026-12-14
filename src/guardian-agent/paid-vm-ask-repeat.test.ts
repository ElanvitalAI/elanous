import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { replayPaidVmDemand } from '../ux-sim/sim-world/supervisors/guardian-paid-vm-ask-repeat.js';

test('a standing OP refusal prevents the repeated paid VM request', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-paid-'));
  try {
    const now = new Date('2026-12-14T02:30:00Z');
    expect(replayPaidVmDemand(root, now, 'valid')).toEqual({
      firstMail: 0, repeatMail: 0, spotRequests: 1, spotCases: 1, autoPaidAllowed: false, pulseCompleted: true, readErrors: 0,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('standing refusal defaults from the decision timestamp and expires at the boundary', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-paid-'));
  try {
    const now = new Date('2026-12-14T02:30:00Z');
    const ledger = new DecisionLedger({ stateDir: root, now: () => now,
      resolveVersion: () => ({ released: null, dev: null, codename: null }),
    });
    const record = ledger.recordSeatDecision({
      seat: 'OP', title: 'paid_vm_standing', delegation: 'VM capacity',
      decidedAt: '2026-12-14T01:30:00Z',
      decision: '{"decision":"no","prefer":"spot"}',
    });
    expect(ledger.paidVmStanding(now, 24)).toEqual({
      decision: 'no', prefer: 'spot', until: '2026-12-15T01:30:00.000Z', ref: record.id,
    });
    expect(ledger.paidVmStanding(new Date('2026-12-15T01:30:00Z'), 24)).toBeNull();
    ledger.recordSeatDecision({
      seat: 'OP', title: 'paid_vm_standing', delegation: 'VM capacity',
      decision: '{"decision":"no","prefer":"spot","until":"invalid"}',
    });
    expect(ledger.paidVmStanding(now, 24)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.each(['incomplete', 'unreadable'] as const)('a %s ledger preserves one hourly OP request and records one error', (mode) => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-paid-'));
  try {
    expect(replayPaidVmDemand(root, new Date('2026-12-14T02:30:00Z'), mode)).toEqual({
      firstMail: 1, repeatMail: 0, spotRequests: 0, spotCases: 0, autoPaidAllowed: false, pulseCompleted: true, readErrors: 1,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('backdated OP records preserve the latest decision, with equal times resolved by append order', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-paid-'));
  try {
    const now = new Date('2026-12-14T02:30:00Z');
    const ledger = new DecisionLedger({ stateDir: root, now: () => now,
      resolveVersion: () => ({ released: null, dev: null, codename: null }),
    });
    const record = (decidedAt: string) => ledger.recordSeatDecision({
      seat: 'OP', title: 'paid_vm_standing', delegation: 'VM capacity',
      decidedAt, decision: '{"decision":"no","prefer":"spot"}',
    });
    const current = record('2026-12-14T01:00:00Z');
    record('2026-12-14T00:00:00Z');
    expect(ledger.paidVmStanding(now, 24)?.ref).toBe(current.id);
    const tie = record('2026-12-14T01:00:00Z');
    expect(ledger.paidVmStanding(now, 24)?.ref).toBe(tie.id);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
