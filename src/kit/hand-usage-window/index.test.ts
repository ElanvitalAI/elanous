// HAND-USAGE-WINDOW unit tests (내부 문서 `HAND-CONTRACT` §5 · §13):
// - synthetic usage_limit(resetAt=+2h) -> 0 allocations for that instance until reset
// - at resetAt (+2h) -> exactly 1 resume candidate (idempotent on re-evaluation)
// - if another instance claimed the work before resetAt -> 0 resume candidates (superseded)
// - resetAt > 24h -> reassign action instead of resume queue
// - overage=true -> 0 allocations · eligible instances ordered by soonest resetAt first
// - pure event-sourced fold replays identically
import { describe, expect, test } from 'bun:test';
import {
  createHandUsageWindowLedger,
  foldHandUsageWindowLedger,
  handUsageWindowSummaryLines,
  loadHandUsageWindowPolicy,
  markWorkClaimed,
  markWorkCompleted,
  parseHandUsageWindowPolicy,
  planUsageLimitResumes,
  recordUsageLimitFailure,
  recordUsageSignal,
  selectDispatchableInstances,
  type HandUsageLedgerEvent,
} from './index.js';

const POLICY = loadHandUsageWindowPolicy();
const T0 = '2030-01-01T00:00:00Z';
const T_PLUS_1H = '2030-01-01T01:00:00Z';
const T_PLUS_2H = '2030-01-01T02:00:00Z';
const T_PLUS_25H = '2030-01-02T01:00:00Z';

describe('HAND-USAGE-WINDOW · usage_limit(+2h), dispatch exclusion, and auto-resume', () => {
  test('usage_limit(resetAt=+2h) -> allocation 0 before reset, resume candidate 1 at resetAt (0 duplicates)', () => {
    let ledger = createHandUsageWindowLedger();
    ledger = recordUsageSignal(ledger, {
      at: T0,
      instanceId: 'hand-b',
      windows: { weekly: { utilization: 0.3, resetAt: '2030-01-05T00:00:00Z' } },
    });

    const failed = recordUsageLimitFailure(
      ledger,
      {
        at: T0,
        instanceId: 'hand-a',
        workId: 'CELL-001',
        sessionId: 'sess-a1',
        turnId: 'turn-a1',
        resetAt: T_PLUS_2H,
        window: 'five_hour',
      },
      POLICY,
    );
    expect(failed.action).toBe('queued-resume');
    ledger = failed.ledger;

    // Before reset (+1h): hand-a gets 0 allocations; hand-b remains eligible.
    const beforeDispatch = selectDispatchableInstances(ledger, ['hand-a', 'hand-b'], T_PLUS_1H, POLICY);
    expect(beforeDispatch.eligible.map((e) => e.instanceId)).toEqual(['hand-b']);
    expect(beforeDispatch.skipped).toEqual([{ instanceId: 'hand-a', reason: 'exhausted' }]);

    // Before reset (+1h): 0 resume candidates ready yet.
    const beforeResume = planUsageLimitResumes(ledger, { nowIso: T_PLUS_1H }, POLICY);
    expect(beforeResume.candidates).toHaveLength(0);
    expect(beforeResume.skipped).toEqual([{ workId: 'CELL-001', instanceId: 'hand-a', reason: 'waiting-reset' }]);

    // At reset (+2h): hand-a becomes eligible again AND emits exactly 1 resume candidate.
    const atResetDispatch = selectDispatchableInstances(ledger, ['hand-a', 'hand-b'], T_PLUS_2H, POLICY);
    expect(atResetDispatch.eligible.map((e) => e.instanceId)).toEqual(['hand-b', 'hand-a']);

    const atResetResume = planUsageLimitResumes(ledger, { nowIso: T_PLUS_2H }, POLICY);
    expect(atResetResume.candidates).toEqual([
      {
        workId: 'CELL-001',
        instanceId: 'hand-a',
        sessionId: 'sess-a1',
        turnId: 'turn-a1',
        resetAt: T_PLUS_2H,
        reason: 'window-reset',
      },
    ]);

    // Idempotency: re-running planner on updated ledger emits 0 duplicate resumes.
    const secondPass = planUsageLimitResumes(atResetResume.ledger, { nowIso: T_PLUS_2H }, POLICY);
    expect(secondPass.candidates).toHaveLength(0);
  });

  test('if another instance already claimed the work before resetAt -> resume candidate 0 (both ledger claim and live activeClaims)', () => {
    // Case 1: claim recorded in ledger before resetAt
    let ledger = createHandUsageWindowLedger();
    ledger = recordUsageLimitFailure(
      ledger,
      {
        at: T0,
        instanceId: 'hand-a',
        workId: 'CELL-002',
        sessionId: 'sess-a2',
        turnId: 'turn-a2',
        resetAt: T_PLUS_2H,
      },
      POLICY,
    ).ledger;
    ledger = markWorkClaimed(ledger, { at: T_PLUS_1H, workId: 'CELL-002', instanceId: 'hand-b' });
    const afterLedgerClaim = planUsageLimitResumes(ledger, { nowIso: T_PLUS_2H }, POLICY);
    expect(afterLedgerClaim.candidates).toHaveLength(0);
    expect(afterLedgerClaim.ledger.resumes[0]?.status).toBe('superseded');
    expect(afterLedgerClaim.ledger.resumes[0]?.settledBy).toBe('hand-b');

    // Case 2: race guard via activeClaims map at resetAt
    const ledger2 = recordUsageLimitFailure(
      createHandUsageWindowLedger(),
      {
        at: T0,
        instanceId: 'hand-a',
        workId: 'CELL-003',
        sessionId: 'sess-a3',
        turnId: 'turn-a3',
        resetAt: T_PLUS_2H,
      },
      POLICY,
    ).ledger;
    const afterRaceGuard = planUsageLimitResumes(
      ledger2,
      { nowIso: T_PLUS_2H, activeClaims: { 'CELL-003': 'hand-c' } },
      POLICY,
    );
    expect(afterRaceGuard.candidates).toHaveLength(0);
    expect(afterRaceGuard.skipped).toEqual([
      { workId: 'CELL-003', instanceId: 'hand-a', reason: 'claimed-by-other-instance' },
    ]);

    // Case 3: work already completed -> 0 resumes
    let ledger3 = recordUsageLimitFailure(
      createHandUsageWindowLedger(),
      {
        at: T0,
        instanceId: 'hand-a',
        workId: 'CELL-004',
        sessionId: 'sess-a4',
        turnId: 'turn-a4',
        resetAt: T_PLUS_2H,
      },
      POLICY,
    ).ledger;
    ledger3 = markWorkCompleted(ledger3, { at: T_PLUS_1H, workId: 'CELL-004', instanceId: 'hand-b' });
    expect(planUsageLimitResumes(ledger3, { nowIso: T_PLUS_2H }, POLICY).candidates).toHaveLength(0);
  });

  test('resetAt > 24h returns reassign instead of queueing auto-resume', () => {
    const res = recordUsageLimitFailure(
      createHandUsageWindowLedger(),
      {
        at: T0,
        instanceId: 'hand-a',
        workId: 'CELL-LONG',
        sessionId: 'sess-l',
        turnId: 'turn-l',
        resetAt: T_PLUS_25H,
        window: 'weekly',
      },
      POLICY,
    );
    expect(res.action).toBe('reassign');
    expect(res.entry.status).toBe('reassigned');
    expect(selectDispatchableInstances(res.ledger, ['hand-a'], T_PLUS_2H, POLICY).eligible).toHaveLength(0);
    expect(planUsageLimitResumes(res.ledger, { nowIso: T_PLUS_25H }, POLICY).candidates).toHaveLength(0);
  });
});

describe('HAND-USAGE-WINDOW · earliest-reset ordering, overage exclusion, and event-sourced fold', () => {
  test('orders eligible accounts by soonest resetAt first and gives overage/full accounts 0 allocations', () => {
    const events: HandUsageLedgerEvent[] = [
      {
        kind: 'usage.signal',
        at: T0,
        instanceId: 'acct-fri',
        windows: { weekly: { utilization: 0.2, resetAt: '2030-01-06T00:00:00Z' } },
      },
      {
        kind: 'usage.signal',
        at: T0,
        instanceId: 'acct-mon',
        windows: { weekly: { utilization: 0.4, resetAt: '2030-01-02T00:00:00Z' } },
      },
      {
        kind: 'usage.signal',
        at: T0,
        instanceId: 'acct-wed',
        windows: { weekly: { utilization: 0.3, resetAt: '2030-01-04T00:00:00Z' } },
      },
      {
        kind: 'usage.signal',
        at: T0,
        instanceId: 'acct-overage',
        overage: true,
        windows: { weekly: { utilization: 0.9, resetAt: '2030-01-01T12:00:00Z' } },
      },
      {
        kind: 'usage.signal',
        at: T0,
        instanceId: 'acct-full',
        windows: { five_hour: { utilization: 1.0, resetAt: T_PLUS_2H } },
      },
    ];
    const folded = foldHandUsageWindowLedger(events, POLICY);
    const sel = selectDispatchableInstances(
      folded,
      ['acct-fri', 'acct-overage', 'acct-wed', 'acct-full', 'acct-mon', 'acct-fresh'],
      T_PLUS_1H,
      POLICY,
    );
    expect(sel.eligible.map((e) => e.instanceId)).toEqual(['acct-mon', 'acct-wed', 'acct-fri', 'acct-fresh']);
    expect(sel.skipped).toEqual([
      { instanceId: 'acct-overage', reason: 'overage' },
      { instanceId: 'acct-full', reason: 'exhausted' },
    ]);
    const lines = handUsageWindowSummaryLines(folded, T_PLUS_1H, POLICY);
    expect(lines.some((l) => l.includes('acct-overage') && l.includes('state=overage'))).toBe(true);
    expect(lines.some((l) => l.includes('acct-full') && l.includes('state=exhausted'))).toBe(true);
  });

  test('fails closed on missing/malformed resetAt or bad policy YAML', () => {
    expect(() =>
      recordUsageLimitFailure(
        createHandUsageWindowLedger(),
        {
          at: T0,
          instanceId: 'hand-a',
          workId: 'CELL-BAD',
          sessionId: 's',
          turnId: 't',
          resetAt: '',
        },
        POLICY,
      ),
    ).toThrow('resetAt');
    expect(() => parseHandUsageWindowPolicy({ version: 2 })).toThrow('version');
    expect(() => parseHandUsageWindowPolicy({ version: 1, windows: ['invalid'] })).toThrow('invalid window');
  });
});
