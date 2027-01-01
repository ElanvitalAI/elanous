// GRID-WATCHES-MANY: the JSON watch door must not classify an unread source as an ordinary unmet condition.
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import type { SimWorldScenario } from '../types.js';
import { runFactsGrid } from '../../../kit/grid/facts-recipe.js';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { armWaker, evaluateWaker, defaultWaitProbes, type SelfTimerDeps } from '../../../msg/self-timer-watch.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-WATCHES-MANY', title: 'Unread watch sources are not treated as unchanged',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'source.json');
    const input = { context: { condition: { kind: 'json-field', path, field: 'status', equals: 'ready' } } };
    const unread = await watchUnitOutput(input);
    assert.equal(unread.result.unknown, true, 'missing source must be unread');
    assert.equal(unread.outcome, 'failed');
    writeFileSync(path, '{broken');
    assert.equal((await watchUnitOutput(input)).result.unknown, true, 'broken source must be unread');
    writeFileSync(path, '{"status":"waiting"}');
    const read = await watchUnitOutput(input);
    assert.equal(read.result.unknown, undefined, 'a valid unequal value is a read');
    assert.equal(read.result.met, false);
    assert.match(read.result.lastReadAt ?? '', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u, 'a successful JSON read has its time');
    assert.equal(unread.result.lastReadAt, undefined, 'an unread source has no read time');

    // C1: the shipped watch entry is used once per body, concurrently, so a captain can
    // observe several sources without losing the evidence or the read time of any one.
    const siblingPath = join(ctx.universeRoot, 'sibling.json');
    const thirdPath = join(ctx.universeRoot, 'third.json');
    writeFileSync(siblingPath, '{"status":"waiting"}');
    writeFileSync(thirdPath, '{"status":"waiting"}');
    const siblingInput = { context: { condition: { kind: 'json-field', path: siblingPath, field: 'status', equals: 'ready' } } };
    const thirdInput = { context: { condition: { kind: 'json-field', path: thirdPath, field: 'status', equals: 'ready' } } };
    const inputs = [input, siblingInput, thirdInput];
    let clock = new Date('2026-12-24T12:00:00.000Z');
    let minute = clock.toISOString().slice(0, 16);
    let readsThisMinute = 0;
    const sharedPerMinuteLimit = 3;
    const baseProbes = defaultConditionProbes({ now: () => clock });
    const probes = {
      ...baseProbes,
      readJson: (candidate: string): unknown => {
        const currentMinute = clock.toISOString().slice(0, 16);
        if (currentMinute !== minute) {
          minute = currentMinute;
          readsThisMinute = 0;
        }
        readsThisMinute += 1;
        assert.ok(readsThisMinute <= sharedPerMinuteLimit,
          `shared source limit expected at most ${sharedPerMinuteLimit} reads in ${minute}, observed ${readsThisMinute}`);
        try { return JSON.parse(readFileSync(candidate, 'utf8')) as unknown; } catch { return undefined; }
      },
    };
    const observeMany = () => Promise.all(inputs.map(source => watchUnitOutput(source, probes)));
    const waitingMany = await observeMany();
    assert.equal(readsThisMinute, sharedPerMinuteLimit, 'all bodies must share one per-minute source budget');
    for (const [index, observed] of waitingMany.entries()) {
      assert.equal(observed.result.unknown, undefined, `source ${index + 1} must be readable`);
      assert.equal(observed.result.met, false, `source ${index + 1} waiting state must be unmet`);
      assert.match(observed.result.lastReadAt ?? '', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u,
        `source ${index + 1} must report its last read time`);
      assert.match(observed.evidence.detail as string, /status="waiting"/u,
        `source ${index + 1} must carry read evidence`);
    }

    let id = 0;
    let merged = false;
    const notices: string[] = [];
    const ledger = new CommitmentLedger({ root: join(ctx.universeRoot, 'ledger'), now: () => clock, newId: () => `c-${++id}`, emit: () => {} });
    const wakerDeps: SelfTimerDeps = {
      root: join(ctx.universeRoot, 'wakers'), ledger, now: () => clock, newId: () => `w-${++id}`, emit: () => {},
      probes: { ...defaultWaitProbes(), prMerged: async () => merged },
      postNotice: async (_seat, body) => { notices.push(body); return notices.length; },
    };
    const wakers = [101, 102, 103].map(pr => {
      const entry = ledger.add({ seat: 'TC', sessionId: `s-${pr}`, text: `Watch PR ${pr}`, evidence: 'request' }).entry;
      return armWaker({ seat: 'TC', commitmentId: entry.id, condition: `pr-merged:${pr}`, withinMs: 300_000, autoClose: true }, wakerDeps).waker;
    });
    for (const waker of wakers) {
      const tick = await evaluateWaker('TC', waker.id, wakerDeps);
      assert.equal(tick.waker.lastCheckedAt, clock.toISOString(), 'each watch must retain its last read time');
    }
    assert.equal(notices.length, 0, 'stable unmerged observations must not generate a change notice');
    merged = true;

    // A transition produces one new evidence line; repeating the stable state does not
    // manufacture another change. The next minute also proves the cap is shared across
    // all three bodies rather than being a per-body allowance.
    writeFileSync(path, '{"status":"ready"}');
    writeFileSync(siblingPath, '{"status":"ready"}');
    writeFileSync(thirdPath, '{"status":"ready"}');
    clock = new Date(clock.getTime() + 60_000);
    const readyMany = await observeMany();
    assert.equal(readsThisMinute, sharedPerMinuteLimit, 'the next minute must admit the same shared budget, not three budgets per body');
    const readyEvidence = readyMany.map(observed => observed.evidence.detail as string);
    for (const waker of wakers) {
      const tick = await evaluateWaker('TC', waker.id, wakerDeps);
      assert.equal(tick.waker.lastCheckedAt, clock.toISOString(), 'a changed watch must retain its new read time');
    }
    assert.equal(notices.length, wakers.length, 'each changed watch must generate one notice');
    for (const pr of [101, 102, 103]) {
      const matching = notices.filter(notice => notice.includes(`PR #${pr} merged`));
      assert.equal(matching.length, 1, `PR ${pr} must be reported once with its observed evidence`);
      assert.match(matching[0]!, /source=gh pr view, observedAt=/u, `PR ${pr} notice must carry source and observation time`);
    }
    for (const [index, observed] of readyMany.entries()) {
      assert.equal(observed.outcome, 'done', `source ${index + 1} change must be reported as done`);
      assert.equal(observed.result.met, true, `source ${index + 1} change must meet the predicate`);
      assert.match(observed.result.lastReadAt ?? '', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u,
        `source ${index + 1} changed read must have its time`);
      assert.match(observed.evidence.detail as string, /status="ready"/u,
        `source ${index + 1} change must carry ready evidence`);
    }
    clock = new Date(clock.getTime() + 60_000);
    const stableMany = await observeMany();
    for (const waker of wakers) await evaluateWaker('TC', waker.id, wakerDeps);
    assert.equal(notices.length, wakers.length, 'stable repeat must not send another change notice');
    assert.deepEqual(stableMany.map(observed => observed.evidence.detail), readyEvidence,
      'an unchanged repeat must not produce a second change report');
    assert.equal(readsThisMinute, sharedPerMinuteLimit, 'the stable repeat must still obey the shared per-minute limit');

    assert.equal(unread.result.lastReadAt, undefined, 'an unread source has no read time');
    let sourceNow = Date.parse('2026-12-24T12:00:00.000Z');
    const sourceReads: { body: string; time: number }[] = [];
    const sourceResult = await runFactsGrid({
      queries: Array.from({ length: 9 }, (_, index) => ({ id: `q${index}`, question: `Observation ${index}?`, sourceId: 'shared-source' })),
      sources: [{ id: 'shared-source', public: true, perMinute: sharedPerMinuteLimit }],
      bodies: ['one', 'two', 'three'], recheckFraction: 0,
    }, {
      now: () => sourceNow,
      wait: async ms => { await Promise.resolve(); sourceNow += ms; },
      fetchFact: async (body, query) => {
        sourceReads.push({ body, time: sourceNow });
        return { value: query.id, source: 'shared-source', date: '2026-12-24' };
      },
    });
    assert.equal(sourceResult.ok, true, 'grid must complete all source reads');
    assert.equal(sourceReads.length, 9, 'all nine requests must reach the source');
    assert.equal(new Set(sourceReads.map(read => read.body)).size, 3, 'all three bodies must request the shared source');
    for (const read of sourceReads) {
      assert.ok(sourceReads.filter(other => other.time >= read.time && other.time < read.time + 60_000).length <= sharedPerMinuteLimit,
        'source reads across all bodies must remain within the shared minute limit');
    }
    // E1: losing a source after a successful observation must not look like a stable read.
    unlinkSync(path);
    const lost = await watchUnitOutput(input, baseProbes);
    assert.equal(lost.result.unknown, true, 'a source lost after a read must be unread');
    assert.equal(lost.outcome, 'failed', 'a source lost after a read must not be reported as done');
    assert.equal(lost.result.lastReadAt, undefined, 'an unread attempt must not acquire a read time');
    assert.equal(lost.evidence.unknown, true, 'unread evidence must identify the unknown source');

    ctx.recorder.event('json-watch-unread', { missing: unread.result.unknown, validMet: read.result.met });
    ctx.recorder.event('multi-watch-change', {
      sources: inputs.length,
      changedReports: notices.length,
      sourceReads,
      perSourceReadTimes: readyMany.map(observed => observed.result.lastReadAt),
      sharedPerMinuteLimit,
      finalEvidence: readyEvidence,
    });
    return { ok: true };
  },
}];
