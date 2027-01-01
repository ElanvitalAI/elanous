import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve, tick, type IncidentIo } from '../../../kit/incident/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-B48DBF78D65B394DBA65-3762-PROOF',
  title: 'Verified closed PR resolves its review incident before the clock',
  async run(ctx) {
    const policy = loadIncidentPolicy().policy;
    assert.ok(policy);
    const openedAt = new Date('2026-12-24T09:54:19.048Z');
    const managerIo: IncidentIo = { stateRoot: ctx.universeRoot, policy, notify: () => {}, facts: {
      hostGone: () => null, kpiOk: () => null, readbackMet: () => null, prClosed: () => null,
    } };
    const nextKey = 'pr-54946-review-must-fix';
    assert.equal(raise(managerIo, {
      key: nextKey, owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'review must fix', by: 'LAND-GRAPH',
    }, openedAt).outcome, 'opened');

    // The incident's own P1 clock records the deadline; TRAIN-MANAGER closes the
    // next review incident through the product's incident entry before that clock.
    const nextIncident = readIncidents(managerIo).find(i => i.key === nextKey);
    assert.ok(nextIncident);
    assert.equal(nextIncident.owner, 'TRAIN-MANAGER');
    const deadline = new Date(nextIncident.meta.deadlineAt);
    const managerClosedAt = new Date('2026-12-24T10:04:19.048Z');
    assert.ok(managerClosedAt.getTime() < deadline.getTime());
    const closed = resolve(managerIo, nextIncident.key, {
      by: 'TRAIN-MANAGER',
      why: 'verified PR #54946 is closed; review must-fix is cleared',
    }, managerClosedAt);
    assert.ok(closed);
    assert.equal(closed.history.at(-1)?.state, 'resolved');
    assert.equal(closed.history.at(-1)?.by, 'TRAIN-MANAGER');
    assert.ok(Date.parse(closed.history.at(-1)!.at) < Date.parse(closed.meta.deadlineAt));
    assert.equal(tick(managerIo, managerClosedAt).autoResolved, undefined);
    assert.equal(readIncidents(managerIo).find(i => i.key === nextKey)?.state, 'resolved');

    // Keep the original closed/open/unknown sweep proof intact in its own state
    // root: only a measured closed PR auto-resolves; open and unknown remain open.
    const sweepIo: IncidentIo = { stateRoot: join(ctx.universeRoot, 'review-sweep-regression'), policy, notify: () => {}, facts: {
      hostGone: () => null, kpiOk: () => null, readbackMet: () => null,
      prClosed: pr => pr === 54946 ? true : pr === 54947 ? false : null,
    } };
    for (const n of [54946, 54947, 54948]) {
      assert.equal(raise(sweepIo, { key: `pr-${n}-review-must-fix`, owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'review must fix', by: 'LAND-GRAPH' }, openedAt).outcome, 'opened');
    }
    const after = new Date('2026-12-24T10:04:19.048Z');
    const result = tick(sweepIo, after);
    assert.deepEqual(result.autoResolved, ['pr-54946-review-must-fix']);
    assert.deepEqual(readIncidents(sweepIo).map(i => [i.key, i.state]), [
      ['pr-54946-review-must-fix', 'resolved'],
      ['pr-54947-review-must-fix', 'detected'],
      ['pr-54948-review-must-fix', 'detected'],
    ]);
    tick(sweepIo, after);
    assert.equal(readIncidents(sweepIo).find(i => i.key === 'pr-54946-review-must-fix')?.state, 'resolved');
    ctx.recorder.event('review-incident', {
      closedPrResolved: true,
      closedBy: 'TRAIN-MANAGER',
      closedAt: managerClosedAt.toISOString(),
      deadline: deadline.toISOString(),
      beforeDeadline: managerClosedAt.getTime() < deadline.getTime(),
      openAndUnknownRemain: true,
    });
    return { ok: true };
  },
}];
