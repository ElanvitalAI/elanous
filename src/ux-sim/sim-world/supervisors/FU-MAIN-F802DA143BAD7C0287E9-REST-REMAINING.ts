import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { spawnSync } from 'node:child_process';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../scenario.js';

const start = new Date('2026-12-20T02:00:00.000Z');
const host = (name: string, factsAt: string): HostFact => ({
  host: name, state: 'active', roles: ['gate'], hq: false, paid: false, paidApproved: false,
  priority: 1, ncpu: null, note: null, source: 'ledger', health: 'healthy', factsAt,
});

const freshnessScene: SimWorldScenario = {
  id: 'FU-MAIN-F802DA143BAD7C0287E9-REST-REMAINING',
  title: 'A silent facts window sends one alarm even without a stale majority',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'freshness');
    const ledger = join(root, 'events.jsonl');
    const cards: { key: string; body: string }[] = [];
    const stale: Record<string, unknown>[] = [];
    const ssh = (() => ({ status: 0, stdout: Buffer.from('8\n1.2\n8388608\n104857600\n') })) as unknown as typeof spawnSync;
    const tick = (hosts: HostFact[], minute: number, hold: string | null) => {
      const rows: Record<string, unknown>[] = [];
      const written = runHostAvailabilityPulse([], new Date(+start + minute * 60_000), root, {
        hosts, probeDeps: { ssh, tailnetPresence: () => 'online' }, checkHq: () => hold,
        poolSize: () => hosts.length,
        publish: (kind, row) => { if (kind === 'facts-stale') rows.push(row); },
        card: (key, body) => { cards.push({ key, body }); return 1; },
      }, ledger);
      stale.push(...rows);
      return { rows, written };
    };
    const initial = [host('fresh', '2026-12-20T02:00:00.000Z'), host('old', '2026-12-14T02:00:00.000Z'), host('also-old', '2026-12-14T02:00:00.000Z')];
    assert.equal(tick(initial, 0, null).written, 2, 'previous stale hosts renew');
    const unchanged = ['fresh', 'old', 'also-old'].map(name => host(name, '2026-12-20T02:00:00.000Z'));
    assert.deepEqual(tick(unchanged, 2, 'hold'), { rows: [], written: 0 }, 'before the policy boundary no facts are stale or written');
    assert.equal(cards.length, 0, 'no early alarm');
    assert.deepEqual(tick(unchanged, 3, 'hold'), { rows: [], written: 0 }, 'at the boundary no facts are stale or written');
    assert.equal(cards.length, 1, 'one alarm at the boundary');
    assert.equal(cards[0]!.key, 'guardian-facts-stall:2026-12-20T02:03:00.000Z');
    assert.equal(cards[0]!.body, 'Guardian facts stalled. Last successful facts write 2026-12-20T02:00:00.000Z. 0/3 reachable hosts stale. Suspected cause: hold. Inspect the lease pulse and HQ network.');
    assert.deepEqual(tick(unchanged, 3, 'hold'), { rows: [], written: 0 }, 'same instant has no new writes');
    assert.deepEqual(tick(unchanged, 4, 'hold'), { rows: [], written: 0 }, 'later repeat has no new writes');
    assert.equal(cards.length, 1, 'the persisted incident suppresses duplicate answers');
    assert.deepEqual(stale.map(row => row.host), ['old', 'also-old'], 'only original stale hosts were reported');
    ctx.recorder.event('facts-window', { cards, stale, minute: 4 });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  freshnessScene,
  { ...freshnessScene, id: 'GOAL-LAND-REPAIR-63754-PROOF' },
];
