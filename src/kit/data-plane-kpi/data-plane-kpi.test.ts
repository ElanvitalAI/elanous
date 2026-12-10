// DATA-PLANE-KPI — the synthetic ledger-injection regression (done-when: envelope ⊕ lease ledgers injected → the six
// numbers equal the expected literals · no shadow mode: the same rows the control plane verifies feed the KPI).
import { describe, expect, test } from 'bun:test';
import { dataPlaneKpi, type EnvelopeRow, type LeaseRow } from './index.js';

describe('DATA-PLANE-KPI', () => {
  test('synthetic envelope + lease + CPU ledgers produce the six expected literals', () => {
    // 10 envelopes: 8 remote accepted (2 of them refused with reasons) · 1 HQ accepted · 1 old-path fallback row.
    const envelopes: EnvelopeRow[] = [
      { jobKey: 'j1', reason: null, envelope: true, remote: true },
      { jobKey: 'j2', reason: null, envelope: true, remote: true },
      { jobKey: 'j3', reason: null, envelope: true, remote: true },
      { jobKey: 'j4', reason: null, envelope: true, remote: true },
      { jobKey: 'j5', reason: null, envelope: true, remote: true },
      { jobKey: 'j6', reason: null, envelope: true, remote: true },
      { jobKey: 'j7', reason: null, envelope: true, remote: true },
      { jobKey: 'j8', reason: 'fingerprint-mismatch', envelope: false, remote: true, refused: true },
      { jobKey: 'j9', reason: null, envelope: true, remote: false },
      { jobKey: 'j10', reason: null, envelope: false, remote: false }, // old local path (fallback, not a refusal)
    ];
    // 5 leases: 3 done · 1 lost · 1 live (live is not an expiry yet).
    const leases: LeaseRow[] = [
      { leaseId: 'l1', status: 'done' },
      { leaseId: 'l2', status: 'done' },
      { leaseId: 'l3', status: 'done' },
      { leaseId: 'l4', status: 'lost' },
      { leaseId: 'l5', status: 'live' },
    ];
    const kpi = dataPlaneKpi({ envelopes, leases, hqCpu: { controlSec: 30, dataSec: 270 }, restarts: [{ gapSec: 0 }, { gapSec: 4 }] });
    // ① control-plane CPU share = 30/(30+270) = 0.1
    expect(kpi.controlPlaneCpuShare).toBe(0.1);
    // ② remote ratio = remote accepted envelopes ÷ all envelope rows = 7/10 (j8 was remote but refused)
    expect(kpi.remoteRatio).toBe(0.7);
    // ③ envelope hit = 8 accepted envelopes ÷ 9 sign/board-eligible rows (8 envelope decisions + 1 old-path · j8 refused = a miss)
    expect(kpi.envelopeHit).toBe(0.889);
    // ④ lease expiry = 1 lost ÷ 4 ended (live not counted)
    expect(kpi.leaseExpiry).toBe(0.25);
    // ⑤ boarding gap = 0 + 4 seconds
    expect(kpi.boardingGapSec).toBe(4);
    // ⑥ envelope refusals by reason — the fallback row is NOT a refusal; only the dropped envelope with its reason counts
    expect(kpi.envelopeRefusals).toEqual({ 'fingerprint-mismatch': 1 });
  });

  test('a refused envelope with no reason lands under no-reason (target 0 · REVIEW-NO-RUN-REASON-REQUIRED)', () => {
    const kpi = dataPlaneKpi({ envelopes: [{ jobKey: 'j1', reason: null, envelope: false, remote: true, refused: true }], leases: [] });
    expect(kpi.envelopeRefusals).toEqual({ 'no-reason': 1 });
    expect(kpi.leaseExpiry).toBe(0); // no ended leases = 0, not NaN
    expect(kpi.controlPlaneCpuShare).toBeNull(); // no CPU sample = unknown, not 0-clamped
    expect(kpi.remoteRatio).toBe(0);
  });
});
