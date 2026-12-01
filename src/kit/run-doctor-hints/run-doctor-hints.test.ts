import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCoachHintCard,
  clusterFailureBurst,
  computeHintAdoptionKpi,
  evaluateDoctorCoachingAndRecovery,
  loadRunDoctorHintsPolicy,
  normalizeFailureSignature,
  readHintLedger,
  recordHintOutcome,
  type CoachKnowledge,
  type StructuredFailureEvent,
} from './index.js';
import { liveActive, readRows } from '../op-phase/live.js';

const temps: string[] = [];
const mkTemp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

afterEach(() => {
  while (temps.length) {
    const d = temps.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('RUN-DOCTOR-HINTS', () => {
  test('done criterion: 8 same-cause failures in 20m -> burst cluster -> auto RECOVERY + OP notify + owner card + batch hand hints + adoption KPI + NORMAL retro', () => {
    const stateRoot = mkTemp('run-doctor-hints-e4-');
    const policy = loadRunDoctorHintsPolicy();
    expect(policy.cluster.thresholdCount).toBe(5);
    expect(policy.cluster.windowMin).toBe(30);

    const now = new Date('2026-12-01T12:20:00.000Z');
    const seats = ['SEAT_1', 'SEAT_2', 'SEAT_3', 'SEAT_4', 'SEAT_5', 'SEAT_6'];

    // 8 failures with the SAME structured cause within 20 minutes (12:01Z..12:19Z)
    const failures: StructuredFailureEvent[] = Array.from({ length: 8 }, (_, idx) => ({
      at: new Date(Date.parse('2026-12-01T12:01:00.000Z') + idx * 2 * 60_000).toISOString(),
      seat: seats[idx % seats.length]!,
      kind: 'ratchet',
      stage: 'rules-and-ratchets',
      cls: 'resource-facts',
      code: 'hq-path-literal',
      cell: `CELL-${idx + 1}`,
      pr: 42000 + idx,
    }));

    const knowledge: CoachKnowledge = {
      recipes: [
        {
          id: 'L-RATCHET-RESOURCE-FACTS',
          title: 'Resource-facts path literal ratchet fix',
          lesson: 'Import DEFAULT_SEAT_STATE_SEGMENTS instead of hardcoding HQ dir literal',
          words: ['resource-facts', 'ratchet', 'hq-path-literal'],
          manual: ['Import DEFAULT_SEAT_STATE_SEGMENTS from src/kit/resource-facts/defaults.js'],
        },
      ],
      pastResolutions: [
        {
          cause: 'ratchet:rules-and-ratchets:resource-facts:hq-path-literal',
          pr: 41549,
          summary: 'Replaced literal directory name with DEFAULT_SEAT_STATE_SEGMENTS[0]',
          pitfall: 'Comments containing the literal path also trigger the scanner',
        },
      ],
      neighborPrs: [
        { pr: 41588, files: ['src/land-graph/land-graph.ts'], summary: 'Touching land-graph.ts in flight' },
      ],
    };

    const posted: Array<{ key: string; to: string; body: string; kind: string }> = [];
    const res = evaluateDoctorCoachingAndRecovery(
      {
        stateRoot,
        now,
        stuckHands: [
          {
            seat: 'SEAT_BIG',
            cell: 'CELL-BIG',
            pr: 42099,
            cause: 'ratchet:rules-and-ratchets:resource-facts:hq-path-literal',
            diffLines: 620,
            diffFiles: [
              'src/land-graph/land-graph.ts',
              'src/land-graph/a.ts',
              'src/land-graph/b.ts',
              'src/kit/remote-hand/a.ts',
              'src/kit/remote-hand/b.ts',
              'src/cli/c1.ts',
              'src/cli/c2.ts',
              'src/cli/c3.ts',
              'src/cli/c4.ts',
            ],
            pregateRedCount: 2,
          },
        ],
        failures,
        knowledge,
        policy,
      },
      {
        post: (key, to, body, kind) => {
          posted.push({ key, to, body, kind });
          return posted.length;
        },
        liaisonOwner: (_cause, kind) => (kind === 'ratchet' ? 'TC' : 'GUARDIAN'),
      },
    );

    // 1. Burst cluster detected (8 failures across 6 seats)
    expect(res.clusters).toHaveLength(1);
    expect(res.clusters[0]!.cause).toBe('ratchet:rules-and-ratchets:resource-facts:hq-path-literal');
    expect(res.clusters[0]!.count).toBe(8);
    expect(res.clusters[0]!.hands).toEqual(seats);
    expect(res.clusters[0]!.owner).toBe('TC');

    // 2. Auto RECOVERY entered in op-phase/ledger.jsonl + OP notified with cancel option
    expect(res.recoveryTriggered).toHaveLength(1);
    expect(res.recoveryTriggered[0]!.desiredId).not.toBeNull();
    const active = liveActive(stateRoot, now.getTime());
    expect(active.active.phase).toBe('RECOVERY');
    expect(active.active.recovery?.cause).toBe('ratchet:rules-and-ratchets:resource-facts:hq-path-literal');
    expect(active.active.recovery?.count).toBe(8);
    const phaseRows = readRows(stateRoot);
    expect(phaseRows.some(r => r.type === 'incident')).toBe(true);
    expect(phaseRows.some(r => r.type === 'phase-request' && r.decision === 'approved')).toBe(true);
    expect(phaseRows.some(r => r.type === 'desired' && r.phase === 'RECOVERY')).toBe(true);

    // 3. Owner repair card sent to TC + batch hints sent to all 6 affected hands + split hint to SEAT_BIG
    const ownerCard = posted.find(p => p.to === 'TC' && p.kind === 'request');
    expect(ownerCard?.body).toContain('폭증 수리 카드');
    expect(ownerCard?.body).toContain('8건');

    const bigHint = res.hintsSent.find(h => h.seat === 'SEAT_BIG');
    expect(bigHint?.triggers).toContain('large-diff');
    expect(bigHint?.splitPlan.length).toBeGreaterThan(0);
    expect(bigHint?.recipeIds).toContain('L-RATCHET-RESOURCE-FACTS');
    expect(bigHint?.similarResolved[0]).toContain('#41549');
    expect(bigHint?.pitfalls.some(p => p.includes('#41588'))).toBe(true);

    for (const s of seats) {
      expect(posted.some(p => p.to === s && p.body.includes('RECOVERY 국면 진입'))).toBe(true);
    }

    // 4. Track hint adoption outcomes -> KPI adoptionRatePct & medianResolveMin
    const issued = readHintLedger(stateRoot).filter(r => r.type === 'issued');
    expect(issued.length).toBe(7); // SEAT_BIG + 6 burst hands
    for (let i = 0; i < 6; i++) {
      recordHintOutcome(stateRoot, {
        hintId: issued[i]!.hintId,
        seat: issued[i]!.seat,
        adopted: i < 5,
        resolvedInMin: i < 5 ? 6 + i * 2 : null,
        resolution: i < 5 ? 'adopted-resolved' : 'ignored',
        now: new Date(now.getTime() + 10 * 60_000),
      });
    }
    const kpi = computeHintAdoptionKpi(readHintLedger(stateRoot));
    expect(kpi.issued).toBe(7);
    expect(kpi.tracked).toBe(6);
    expect(kpi.adopted).toBe(5);
    expect(kpi.adoptionRatePct).toBe(83.3);
    expect(kpi.medianResolveMin).toBe(10);

    // 5. Cause resolved -> returns to NORMAL with 1-line retro
    const resolvedRun = evaluateDoctorCoachingAndRecovery(
      {
        stateRoot,
        now: new Date(now.getTime() + 15 * 60_000),
        stuckHands: [],
        failures: [],
        knowledge,
        resolvedCauses: [{ cause: 'ratchet:rules-and-ratchets:resource-facts:hq-path-literal', retro: '회고: defaults.ts 상수 공유로 전 손 수습 완료' }],
        policy,
      },
      { post: () => 1 },
    );
    expect(resolvedRun.recoveryResolved).toHaveLength(1);
    const after = liveActive(stateRoot, now.getTime() + 16 * 60_000);
    expect(after.active.phase).toBe('NORMAL');
    const afterRows = readRows(stateRoot);
    expect(afterRows.some(r => r.type === 'resolved' && r.cause === 'ratchet:rules-and-ratchets:resource-facts:hq-path-literal')).toBe(true);
  });

  test('under-threshold or outside time window never triggers false RECOVERY; structured signatures normalize deterministically', () => {
    const policy = loadRunDoctorHintsPolicy();
    const now = new Date('2026-12-01T12:30:00.000Z');
    expect(normalizeFailureSignature({ kind: 'pregate', stage: 'changed-tsc', cls: 'TS2322', code: 'work-root' }))
      .toBe('pregate:changed-tsc:ts2322:work-root');

    // Only 4 failures inside window (below threshold 5) + 4 stale failures (>30m old) -> 0 burst clusters
    const events: StructuredFailureEvent[] = [
      ...Array.from({ length: 4 }, (_, i) => ({
        at: new Date(now.getTime() - (i + 1) * 60_000).toISOString(),
        seat: `S_${i}`,
        kind: 'pregate' as const,
        stage: 'changed-tsc',
        cls: 'timeout',
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        at: new Date(now.getTime() - (45 + i) * 60_000).toISOString(),
        seat: `OLD_${i}`,
        kind: 'pregate' as const,
        stage: 'changed-tsc',
        cls: 'timeout',
      })),
    ];
    expect(clusterFailureBurst(events, policy, now)).toEqual([]);

    // Healthy hand with no triggers produces no hint card
    expect(buildCoachHintCard({ seat: 'SEAT_OK', silentMin: 2, repeatFailCount: 0, diffLines: 50 }, {}, policy, now)).toBeNull();
  });
});
