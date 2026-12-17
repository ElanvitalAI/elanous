import { strict as assert } from 'node:assert';
import { auditLanding, loadAuditPolicy } from '../../../kit/landing-audit/index.js';
import { landExcludedDetail, loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-LANE-STOP-AFTER-N',
  title: 'Park a PR after three failed repairs on the same head and resume on a new head',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const policy = loadRepairPolicy();
    assert.equal(policy?.needsRebuildAfter, 3);
    assert(policy);
    const start = Date.parse('2026-12-17T00:00:00Z');
    const oldHead = 'a'.repeat(40);
    const newHead = 'b'.repeat(40);
    const pr = { number: 42843, head: oldHead, headRef: 'fixture/stale', base: 'main', state: 'OPEN' as const,
      draft: false, title: 'Stale change', author: 'fixture', files: ['src/a.ts', 'src/b.ts'] };
    const comments: { cycle: number; number: number; body: string }[] = [];
    const attempts: number[] = [];
    let lane = '42843|p0 parked: repair-lane head=' + oldHead + ' (conflict)\n';
    // The land reader skips synthetic ledger rows. Keep real rows confined to this universe.
    const tick = async (cycle: number, head: string) => {
      const result = await repairRun({
        stateRoot, now: new Date(start + cycle * 600_000), prs: [{ ...pr, head }],
        policy: { ...policy, engineHash: `engine-${cycle}` }, incident: null, behind: () => 1200,
        repair(target) {
          attempts.push(cycle);
          return { pr: target.pr, head: target.head, result: 'rework', why: 'own-file hunks left: src/a.ts, src/b.ts' };
        },
        comment(number, body) { comments.push({ cycle, number, body }); return true; },
        queue: {
          read: () => [], take() {}, requeue() {},
          transact(update) {
            const next = update(lane);
            if (next !== undefined) lane = next;
            return true;
          },
        },
        post() {},
      });
      const heads = result.targets.map(t => t.head);
      ctx.recorder.event('repair-lane.tick', { cycle, heads, lane, comments: comments.length, parked: result.board.needsRebuild });
      return heads;
    };
    for (const cycle of [1, 2, 3]) assert.deepEqual(await tick(cycle, oldHead), [oldHead]);
    assert.deepEqual(await tick(4, oldHead), []);
    assert.match(lane.trim(), /^42843\|p0 parked: repair-lane needs-rebuild: .* head=a{40}$/u);
    assert.deepEqual(await tick(5, oldHead), []);

    const excluded = landExcludedDetail(stateRoot, [pr], policy).get(42843);
    assert.equal(excluded?.state, 'needs-rebuild');
    assert(excluded);
    const audit = auditLanding({
      rows: [{ at: start, pr: 42843, head: oldHead, source: 'ledger', cls: 'merge-conflict', text: excluded.why,
        host: null, shardRed: false, ownerlessCard: false }],
      prev: [], nowMs: start + 3_000_000, policy: loadAuditPolicy(), upOf: () => null, tickAgeMin: () => 1,
    });
    ctx.recorder.event('landing.audit', { aside: audit.aside, top: audit.top });
    assert.deepEqual(audit.aside?.map(row => [row.id, row.count]), [['needs-rebuild', 1]]);
    assert.deepEqual(audit.top, []);
    assert.equal(landExcludedDetail(stateRoot, [{ ...pr, head: newHead }], policy).size, 0);
    assert.deepEqual(await tick(6, newHead), [newHead]);
    assert.deepEqual(attempts, [1, 2, 3, 6]);
    assert.deepEqual(comments.map(c => [c.cycle, c.number]), [[3, 42843]]);
    const body = comments[0]!.body;
    assert.match(body, /needs-rebuild.*@aaaaaaaaaaaa.*3회/u);
    assert.match(body, /main 보다 1200 커밋 뒤 · 충돌 파일 2.*새 가지로 다시 올리거나 닫기.*함대 XS8/u);
    return { ok: true };
  },
}];
