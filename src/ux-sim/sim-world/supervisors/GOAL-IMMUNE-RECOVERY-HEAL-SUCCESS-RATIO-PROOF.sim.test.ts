import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { collectLoopView, loadLoopViewPolicy } from '../../../loop-agent/v3/loop-view.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { reapHands, type ReapDoors } from '../../../kit/stall-elan/hand-reap.js';
import { triagePolicy } from '../../../kit/stall-elan/triage-policy.js';
import type { HandView } from '../../../kit/hand-stall/index.js';
import pinned from './GOAL-IMMUNE-RECOVERY-HEAL-SUCCESS-RATIO-PROOF.expect.json';

// No process lifecycle changes: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are N/A.
test('heal_success_ratio measures outcomes, not requests or an empty window', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-ratio-'));
  const policy = parse(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/run-doctor/policies.yaml'), 'utf8'));
  const period = triagePolicy().period_min! * 60_000;
  const start = Math.floor(Date.now() / period) * period;
  const posts: string[] = [], releases: string[] = [];
  let refuse = false;
  const doors: ReapDoors = {
    hub: root, paths: () => [], mail: [],
    async nudge() { throw Error('Unexpected nudge'); },
    async close() { throw Error('Unexpected close'); },
    release(_, cell) { releases.push(cell); },
    post(_, to) { posts.push(to); return refuse && to === 'GUARDIAN' ? false : 1; },
  };
  const hand = (id: string, extra: Partial<HandView> = {}): HandView => ({
    seat: 'HAND-' + id, address: id, ledger: { heldCells: [id] }, ...extra,
  });
  const tick = (at: number, views: HandView[]) => withPolicies(policy, () => reapHands(root, views, at, doors));
  const persisted = () => JSON.parse(readFileSync(join(root, 'loop-agents/run-doctor/hand-reap-kpi.json'), 'utf8'));
  const row = () => collectLoopView({
    cardsRoot: join(import.meta.dir, '../../../../graphs/loop-agents'), stateRoot: root,
    target: 'run-doctor', now: new Date(start), policy: loadLoopViewPolicy(),
  }).kpis.find(k => k.line.startsWith('heal_success_ratio '));
  try {
    const empty = await tick(start, []);
    expect(empty.kpi.heal_success_ratio).toBe(pinned.empty);
    expect(empty.breach).toBe(false);
    expect(row()).toMatchObject({ ok: null });
    expect(row()?.line).toContain('heal_success_ratio ? ratio');
    expect((await tick(start, [])).kpi.heal_success_ratio).toBe(pinned.empty); // checkpoint readback
    const pending = await tick(start + period, [hand('PENDING', { screen: 'rate-limited' })]);
    expect(pending.kpi.heal_success_ratio).toBe(pinned.pending);
    expect(posts).toContain('GUARDIAN');
    expect(persisted().heal_success_ratio).toBe(pinned.pending);
    refuse = true;
    const mixed = await tick(start + 2 * period, [
      hand('SUCCESS', { claims: [{ cell: 'keep', priority: 'P0' }, { cell: 'release', priority: 'P2' }] }),
      hand('FAILED', { screen: 'rate-limited' }),
    ]);
    expect(releases).toEqual(['release']);
    expect(mixed.kpi.heal_success_ratio).toBe(pinned.mixed);
    expect(persisted().heal_success_ratio).toBe(pinned.mixed);
    expect(mixed.breach).toBe(true);
    expect(row()).toMatchObject({ ok: false });
    expect(row()?.line).toContain('heal_success_ratio 0.5 ratio');
    expect(posts).toContain('OP');
    refuse = false;
    // Failed routing stays failed until a real retry and subsequent progress clear the episode.
    const retryAt = start + 3 * period + triagePolicy().backoff_min! * 60_000;
    await tick(retryAt, [hand('FAILED', { screen: 'rate-limited' })]);
    const recovered = await tick(retryAt + period, ['FAILED', 'PENDING'].map(id => hand(id, { progress: retryAt + 1 })));
    expect(recovered.kpi.heal_success_ratio).toBe(pinned.recovered);
    expect(recovered.kpi.stuck_hands_open).toBe(0);
    expect(row()).toMatchObject({ ok: true });
    const expired = await tick(retryAt + 2 * period + policy.window_h * 3_600_000, []);
    expect(expired.kpi.heal_success_ratio).toBe(pinned.expired);
    expect(persisted().heal_success_ratio).toBe(pinned.expired);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
