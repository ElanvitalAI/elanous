// ELS-ORCH-GROUP-FANOUT: envelope-backed group spawn(N) → collect-all → parent reduce,
// bounded by federation.yaml `max_parallel`.
import { describe, expect, test } from 'bun:test';
import { MsgStore } from '../msg/msg-store.js';
import { parseWorkspaceConfig } from './workspace-config.js';
import {
  resolveGroupMaxParallel,
  runGroupFanout,
  type GroupFanoutBranch,
  type GroupFanoutProgress,
} from './orch-group-fanout.js';

const FIXED = new Date('2026-12-02T05:20:00.000Z');

const FEDERATION_YAML = [
  'version: 1',
  'seats:',
  '  OP:',
  '    runtime: eln',
  '    host: local',
  '    cwd: /tmp/op',
  '    max_parallel: 2',
  '  NEWS:',
  '    runtime: eln',
  '    host: local',
  '    cwd: /tmp/news',
  '    max_parallel: 1',
  '  MARKET:',
  '    runtime: eln',
  '    host: local',
  '    cwd: /tmp/market',
  '    max_parallel: 1',
  '  SENTIMENT:',
  '    runtime: eln',
  '    host: local',
  '    cwd: /tmp/sentiment',
  '    max_parallel: 1',
  '  ASIDE:',
  '    runtime: eln',
  '    host: local',
  '    cwd: /tmp/aside',
  '    max_parallel: 1',
  'spaces:',
  '  DEMO:',
  '    coordinator: OP',
  '    seats: [OP, NEWS, MARKET, SENTIMENT, ASIDE]',
].join('\n');

describe('ELS-ORCH-GROUP-FANOUT: envelope spawn(N) → collect-all → parent reduce', () => {
  test('enforces federation.yaml max_parallel cap, persists request/reply envelopes + receipts, and reduces all branches', async () => {
    const parsed = parseWorkspaceConfig(FEDERATION_YAML, '/tmp/federation.yaml', '/tmp');
    expect(parsed.errors).toEqual([]);
    const federation = parsed.config!;
    expect(resolveGroupMaxParallel(federation, 'OP')).toBe(2);
    // Caller requesting higher concurrency than federation.yaml is clamped to federation.yaml max_parallel.
    expect(resolveGroupMaxParallel(federation, 'OP', 8)).toBe(2); // 출처: ELS-ORCH-GROUP-FANOUT — verify clamp against federation.yaml max_parallel=2

    const store = new MsgStore(':memory:', { now: () => FIXED });
    try {
      const branches: GroupFanoutBranch[] = [
        { id: 'news', to: 'NEWS', goal: 'Collect 2027 broker outlooks' },
        { id: 'market', to: 'MARKET', goal: 'Collect KOSPI + foreign flow' },
        { id: 'sentiment', to: 'SENTIMENT', goal: 'Collect social pulse' },
        { id: 'aside', to: 'ASIDE', goal: 'Collect logged-in browser report', optional: true },
      ];
      const progress: GroupFanoutProgress[] = [];
      let live = 0;
      let observedPeak = 0;

      const requestedOverCap = federation.seats.OP!.max_parallel * 5;
      const result = await runGroupFanout({
        store,
        parentSeat: 'OP',
        federation,
        maxParallel: requestedOverCap,
        correlationId: 'demo-2027-outlook',
        branches,
        now: () => FIXED,
        onProgress: (ev) => progress.push(ev),
        runBranch: async (branch) => {
          live += 1;
          if (live > observedPeak) observedPeak = live;
          await new Promise<void>((resolve) => setTimeout(resolve, 15)); // 출처: ELS-ORCH-GROUP-FANOUT — overlap window to measure concurrency
          live -= 1;
          return {
            ok: true,
            summary: `${branch.id} collected`,
            output: { score: branch.id.length },
            artifacts: [{ path: `/tmp/${branch.id}.json`, sha: `sha-${branch.id}` }],
          };
        },
        reduce: ({ defaultSummary, outcomes }) => ({
          ...defaultSummary,
          totalScore: outcomes.reduce((acc, o) => acc + ((o.output as { score: number }).score ?? 0), 0),
        }),
      });

      expect(result.maxParallel).toBe(2);
      expect(result.peakInFlight).toBeLessThanOrEqual(2);
      expect(observedPeak).toBe(2);
      expect(result.collected.timedOut).toBe(false);
      expect(result.collected.done).toBe(4);
      expect(result.collected.failed).toBe(0);
      expect(result.collected.pending).toBe(0);
      expect(result.collected.replies).toHaveLength(4);
      expect(result.collected.receipts).toEqual({
        NEWS: 'done',
        MARKET: 'done',
        SENTIMENT: 'done',
        ASIDE: 'done',
      });
      expect(result.reduced.ok).toBe(true);
      expect(result.reduced.artifacts).toHaveLength(4);
      expect(result.reduced.totalScore).toBe('news'.length + 'market'.length + 'sentiment'.length + 'aside'.length);
      expect(progress.at(-1)?.completed).toBe(4);
      expect(progress.at(-1)?.total).toBe(4);
    } finally {
      store.close();
    }
  });

  test('isolates branch failures: optional failure still passes group; required failure marks reduced.ok=false', async () => {
    const parsed = parseWorkspaceConfig(FEDERATION_YAML, '/tmp/federation.yaml', '/tmp');
    const federation = parsed.config!;
    const store = new MsgStore(':memory:', { now: () => FIXED });

    try {
      const optionalFail = await runGroupFanout({
        store,
        parentSeat: 'OP',
        federation,
        correlationId: 'group-opt-fail',
        branches: [
          { id: 'news', to: 'NEWS', goal: 'Fetch news' },
          { id: 'aside', to: 'ASIDE', goal: 'Optional browser check', optional: true },
        ],
        runBranch: async (branch) => {
          if (branch.id === 'aside') throw new Error('Aside not running');
          return { ok: true, summary: 'news ok' };
        },
      });

      expect(optionalFail.collected.done).toBe(1);
      expect(optionalFail.collected.failed).toBe(1);
      expect(optionalFail.reduced.optionalFailed).toBe(1);
      expect(optionalFail.reduced.requiredFailed).toBe(0);
      expect(optionalFail.reduced.ok).toBe(true);

      const requiredFail = await runGroupFanout({
        store,
        parentSeat: 'OP',
        federation,
        correlationId: 'group-req-fail',
        branches: [
          { id: 'news', to: 'NEWS', goal: 'Fetch news' },
          { id: 'market', to: 'MARKET', goal: 'Fetch market' },
        ],
        runBranch: async (branch) => {
          if (branch.id === 'market') return { ok: false, summary: 'market API 503' };
          return { ok: true, summary: 'news ok' };
        },
      });

      expect(requiredFail.collected.done).toBe(1);
      expect(requiredFail.collected.failed).toBe(1);
      expect(requiredFail.reduced.requiredFailed).toBe(1);
      expect(requiredFail.reduced.ok).toBe(false);
    } finally {
      store.close();
    }
  });

  test('defaults fail-closed to maxParallel=1 without federation config and rejects duplicate branch ids', async () => {
    expect(resolveGroupMaxParallel(undefined, 'OP')).toBe(1);
    const store = new MsgStore(':memory:', { now: () => FIXED });
    try {
      await expect(runGroupFanout({
        store,
        parentSeat: 'OP',
        branches: [
          { id: 'dup', to: 'NEWS', goal: 'one' },
          { id: 'dup', to: 'MARKET', goal: 'two' },
        ],
        runBranch: async () => ({ ok: true, summary: 'ok' }),
      })).rejects.toThrow(/duplicate branch id/);
    } finally {
      store.close();
    }
  });
});

test('device card bounds a silent hand and keeps its sibling in input order', async () => {
  const { collectDeviceCard } = await import('./orch-group-fanout.js');
  const hands = ['silent', 'ready'].map(host => ({ host, os: 'linux', route: 'tailnet' as const }));
  const card = await collectDeviceCard(hands, 'tabs', 10, async hand =>
    hand === hands[0] ? new Promise<number>(() => {}) : 2);
  expect(card.receipts).toEqual([{ ...hands[0], reason: 'timeout' }, { ...hands[1], count: 2 }]);
});
