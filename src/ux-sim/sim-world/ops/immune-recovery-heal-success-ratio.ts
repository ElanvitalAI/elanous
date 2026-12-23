// IMMUNE-RECOVERY-HEAL-SUCCESS-RATIO — heal_success_ratio KPI row in run-doctor loop view
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { collectLoopView, loadLoopViewPolicy } from '../../../loop-agent/v3/loop-view.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { reapHands, type ReapDoors } from '../../../kit/stall-elan/hand-reap.js';
import { triagePolicy } from '../../../kit/stall-elan/triage-policy.js';
import type { HandView } from '../../../kit/hand-stall/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-RECOVERY-HEAL-SUCCESS-RATIO',
    title: 'heal_success_ratio KPI row in run-doctor loop view',
    async run(ctx) {
      const root = ctx.universeRoot;
      const cardsRoot = join(import.meta.dir, '../../../../graphs/loop-agents');
      const policy = parse(readFileSync(join(cardsRoot, 'run-doctor/policies.yaml'), 'utf8'));
      const tp = triagePolicy();
      const period = tp.period_min! * 60_000;
      const start = Math.floor(Date.parse('2026-12-22T09:00:00Z') / period) * period;

      let refuseGuardian = false;
      const posts: string[] = [];
      const releases: string[] = [];
      const doors: ReapDoors = {
        hub: root,
        paths: () => [],
        mail: [],
        async nudge() { throw new Error('Unexpected nudge'); },
        async close() { throw new Error('Unexpected close'); },
        release(_, cell) { releases.push(cell); },
        post(_, to) {
          posts.push(to);
          return refuseGuardian && to === 'GUARDIAN' ? false : 1;
        },
      };

      const hand = (id: string, extra: Partial<HandView> = {}): HandView => ({
        seat: 'HAND-' + id,
        address: id,
        ledger: { heldCells: [id] },
        ...extra,
      });

      const tick = (at: number, views: HandView[]) =>
        withPolicies(policy, () => reapHands(root, views, at, doors));

      const kpiRow = () =>
        collectLoopView({
          cardsRoot,
          stateRoot: root,
          target: 'run-doctor',
          now: new Date(start),
          policy: loadLoopViewPolicy(),
        }).kpis.find(k => k.line.startsWith('heal_success_ratio '));

      // 1. Empty window: ratio is null and KPI row is present as unknown.
      const empty = await tick(start, []);
      assert.equal(empty.kpi.heal_success_ratio, null);
      const emptyRow = kpiRow();
      assert.ok(emptyRow, 'heal_success_ratio KPI row must be present when empty');
      assert.equal(emptyRow.ok, null);
      assert.ok(emptyRow.line.includes('heal_success_ratio ? ratio'), `unexpected empty row: ${emptyRow.line}`);
      ctx.recorder.event('kpi.empty', { line: emptyRow.line, ok: emptyRow.ok });

      // 2. Mixed outcome (1 healed via release, 1 failed GUARDIAN handoff): 0.5 breach row.
      refuseGuardian = true;
      const mixed = await tick(start + period, [
        hand('SUCCESS', { claims: [{ cell: 'keep', priority: 'P0' }, { cell: 'release', priority: 'P2' }] }),
        hand('FAILED', { screen: 'rate-limited' }),
      ]);
      assert.deepEqual(releases, ['release']);
      assert.equal(mixed.kpi.heal_success_ratio, 0.5);
      assert.equal(mixed.breach, true);
      const mixedRow = kpiRow();
      assert.ok(mixedRow, 'heal_success_ratio KPI row must be present on mixed outcomes');
      assert.equal(mixedRow.ok, false);
      assert.ok(mixedRow.line.includes('heal_success_ratio 0.5 ratio'), `unexpected mixed row: ${mixedRow.line}`);
      ctx.recorder.event('kpi.mixed', { line: mixedRow.line, ok: mixedRow.ok });

      // 3. Recovery clears the failed episode: ratio becomes 1 and KPI row turns ok=true.
      refuseGuardian = false;
      const retryAt = start + 2 * period + tp.backoff_min! * 60_000;
      await tick(retryAt, [hand('FAILED', { screen: 'rate-limited' })]);
      const recovered = await tick(retryAt + period, [hand('FAILED', { progress: retryAt + 1 })]);
      assert.equal(recovered.kpi.heal_success_ratio, 1);
      const recoveredRow = kpiRow();
      assert.ok(recoveredRow, 'heal_success_ratio KPI row must be present after recovery');
      assert.equal(recoveredRow.ok, true);
      assert.ok(recoveredRow.line.includes('heal_success_ratio 1 ratio'), `unexpected recovered row: ${recoveredRow.line}`);
      ctx.recorder.event('kpi.recovered', { line: recoveredRow.line, ok: recoveredRow.ok });

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 4 });
      return { ok: true };
    },
  },
];
