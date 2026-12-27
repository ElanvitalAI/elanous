// Legacy state could contain multiple entries for the same failure after a new error appeared.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadRetryPolicy, retryOfficeRollout, type RolloutPC, type RolloutRetryPort } from '../../../office-rollout/retry.js';
import { checkMainTypes, mainTypesPath, type MainTypesIo } from '../../../land-graph/train/main-types.js';
import { simWorldScenarios as workNextScenarios } from '../supervisors/goal-work-next-empty-with-ready-cells-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-LAND-GRAPH-TRAIN',
  title: 'Legacy type failures retain every error',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'legacy-types-'));
    const now = new Date('2026-12-23T00:00:00Z');
    const oldError = 'src/old.ts: error TS2322: old error';
    const newError = 'src/new.ts: error TS2322: new error';
    const row = await submitFailure('Main has new type errors from #201', {
      kind: 'loop', ref: 'main-types:201', by: 'TRAIN-MANAGER', goalId: 'LEGACY-GOAL-201', evidence: oldError,
    }, root, +now);
    // This is the historical on-disk shape, after a new error arrived before the old one cleared.
    writeJsonAtomic(mainTypesPath(root), {
      commit: 'a', at: now.toISOString(), errors: [oldError, newError],
      open: [{ id: row.id, pr: 201, errors: [newError] }, { id: row.id, pr: 201, errors: [oldError] }],
    });
    let errors = [oldError, newError];
    const io: MainTypesIo = { clock: () => new Date(now), lands: () => [], check: async () => ({ errors }) };
    const next = async (head: string) => { now.setTime(+now + 11 * 60_000); return checkMainTypes(root, head, io); };
    await next('b');
    const merged = readJson<{ bundles: { id: string; errors: string[] }[] }>(mainTypesPath(root))?.bundles.find(o => o.id === row.id);
    errors = [newError];
    await next('c');
    const retained = failures(root).find(r => r.id === row.id)?.closed === undefined;
    errors = [];
    await next('d');
    const closed = failures(root).find(r => r.id === row.id)?.closed !== undefined;
    // Older failures without a goal are re-bundled; a superseded row may close only
    // after its remaining diagnostics have been handed to a replacement bundle.
    const noGoalRoot = mkdtempSync(join(ctx.universeRoot, 'legacy-no-goal-'));
    const noGoalRow = await submitFailure('Main has new type errors from #202', {
      kind: 'loop', ref: 'main-types:202', by: 'TRAIN-MANAGER', evidence: oldError,
    }, noGoalRoot, +now);
    writeJsonAtomic(mainTypesPath(noGoalRoot), {
      commit: 'a', at: now.toISOString(), errors: [oldError, newError],
      open: [{ id: noGoalRow.id, pr: 202, errors: [newError] }, { id: noGoalRow.id, pr: 202, errors: [oldError] }],
    });
    let noGoalErrors = [newError];
    const noGoalIo: MainTypesIo = { clock: () => new Date(now), lands: () => [], check: async () => ({ errors: noGoalErrors }) };
    now.setTime(+now + 11 * 60_000);
    await checkMainTypes(noGoalRoot, 'b', noGoalIo);
    const noGoalState = readJson<{ bundles: { id: string; errors: string[] }[]; open: { id: string; errors: string[] }[]; unbundled: string[] }>(mainTypesPath(noGoalRoot));
    const noGoalRows = failures(noGoalRoot);
    const noGoalRetained = !!noGoalState?.bundles.some(b => b.errors.includes(newError) && noGoalRows.some(r => r.id === b.id && r.closed === undefined))
      || !!noGoalState?.open.some(o => o.errors.includes(newError) && noGoalRows.some(r => r.id === o.id && r.closed === undefined))
      || !!noGoalState?.unbundled.includes(newError);
    noGoalErrors = [];
    now.setTime(+now + 11 * 60_000);
    await checkMainTypes(noGoalRoot, 'c', noGoalIo);
    const noGoalClosed = failures(noGoalRoot).filter(r => r.ref?.startsWith('main-types:')).every(r => r.closed !== undefined);

    // Modern rounds use separate bundles rather than adding another open row to the PR.
    // Drive the actual sequence from a clean state, with both errors attributed to #201.
    const liveRoot = mkdtempSync(join(ctx.universeRoot, 'live-types-'));
    let liveErrors: string[] = [];
    const liveIo: MainTypesIo = {
      clock: () => new Date(now),
      lands: () => [{ sha: 'abc', pr: 201, files: ['src/old.ts', 'src/new.ts'] }],
      check: async () => ({ errors: liveErrors }),
    };
    const liveNext = async (head: string) => { now.setTime(+now + 11 * 60_000); return checkMainTypes(liveRoot, head, liveIo); };
    await liveNext('clean');
    liveErrors = [oldError];
    const oldVerdict = await liveNext('old');
    liveErrors = [oldError, newError];
    const addedVerdict = await liveNext('added');
    const addedState = readJson<{ bundles: { errors: string[] }[]; unbundled: string[] }>(mainTypesPath(liveRoot));
    const bothTracked = [oldError, newError].every(e => [...(addedState?.bundles.flatMap(b => b.errors) ?? []), ...(addedState?.unbundled ?? [])].includes(e));
    liveErrors = [newError];
    await liveNext('old-fixed');
    const afterState = readJson<{ bundles: { id: string; errors: string[] }[]; unbundled: string[] }>(mainTypesPath(liveRoot));
    const liveRows = failures(liveRoot);
    const newTracked = !!afterState?.bundles.some(b => b.errors.includes(newError) && liveRows.some(r => r.id === b.id && r.closed === undefined)) || !!afterState?.unbundled.includes(newError);
    liveErrors = [];
    await liveNext('all-fixed');
    const allClosed = failures(liveRoot).filter(r => r.ref?.startsWith('main-types:')).every(r => r.closed !== undefined);

    const got = { merged: merged?.errors.slice().sort(), retained, closed, noGoalRetained, noGoalClosed, oldVerdict, addedVerdict, bothTracked, newTracked, allClosed };
    ctx.recorder.event('legacy-and-live-type-failures', got);
    const typesOk = JSON.stringify(got) === JSON.stringify({ merged: [newError, oldError], retained: true, closed: true, noGoalRetained: true, noGoalClosed: true, oldVerdict: 'new-errors', addedVerdict: 'new-errors', bothTracked: true, newTracked: true, allClosed: true });

    // Keep the other two promised lines in this same shipped land entry. These are
    // calls to the real doors, not copies of their assertions: the only supplied
    // inputs are the synthetic board/event and the device adapter below.
    const workNext = await workNextScenarios[0]!.run(ctx);
    assert.deepEqual(workNext, { ok: true });

    const retryFile = join(ctx.universeRoot, 'core-retry-pcs.json');
    const pc = (handle: string, retries: number): RolloutPC => ({ handle, retries, state: 'failed', lastReason: 'old-reason', receipts: {} });
    const put = (pcs: RolloutPC[]) => writeFileSync(retryFile, JSON.stringify(pcs));
    const get = (): RolloutPC[] => JSON.parse(readFileSync(retryFile, 'utf8'));
    const max = loadRetryPolicy().maxRetriesPerPC;
    assert.ok(max > 0);
    let cutAfterNeedsHumanSave = false;
    const retryCalls: string[] = [];
    const retryPort: RolloutRetryPort = {
      async withIdleRun(_handle, work) { return { value: await work(get()) }; },
      async save(value) {
        const rows = get(), index = rows.findIndex(row => row.handle === value.handle);
        assert.notEqual(index, -1);
        rows[index] = structuredClone(value);
        put(rows);
        if (cutAfterNeedsHumanSave && value.state === 'needs-human') throw Error('cut-after-save');
      },
      async resume(handle, stages, receipt) {
        retryCalls.push(handle);
        if (handle === 'failed-receipt') {
          await receipt('install', { state: 'failed', reason: 'latest-failure' });
          throw Error('adapter-rejected-after-failed-receipt');
        }
        for (const stage of stages) await receipt(stage, { state: 'complete' });
      },
      observe() {},
    };
    put([pc('failed-receipt', max - 1), pc('follow-up', 0)]);
    const retryResult = await retryOfficeRollout('office', retryPort);
    assert.deepEqual(retryResult, { refused: false, retried: 2, cards: [{ kind: 'needs-human', pcHandle: 'failed-receipt', reason: 'latest-failure' }] });
    assert.deepEqual(retryCalls, ['failed-receipt', 'follow-up']);
    assert.equal(get()[0]?.state, 'needs-human');
    assert.equal(get()[1]?.state, 'complete');

    // The handoff save is durable even when the adapter rejects immediately
    // afterwards. A second call must recover the last reason as a card.
    cutAfterNeedsHumanSave = true;
    put([{ ...pc('interrupted', max), lastReason: 'saved-before-cut' }]);
    await assert.rejects(retryOfficeRollout('office', retryPort), /cut-after-save/);
    assert.equal(get()[0]?.state, 'needs-human');
    cutAfterNeedsHumanSave = false;
    assert.deepEqual((await retryOfficeRollout('office', retryPort)).cards, [{ kind: 'needs-human', pcHandle: 'interrupted', reason: 'saved-before-cut' }]);

    const evidence = { typesOk, workNext: workNext.ok, retryRecovery: true, retryResult };
    ctx.recorder.event('core-findings-land-graph-train', evidence);
    return typesOk && evidence.workNext && evidence.retryRecovery ? { ok: true } : simWorldFailure(JSON.stringify(evidence));
  },
}];
