// Evidence for WINMAC-THREE-BRANCHES-CLOSED: totals by code, discrepancies, 2-of-3 partial card, selective retry updating the same card, duplicate file and yesterday's file rejection.
import assert from 'node:assert/strict';
import { existsSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOfficeJob, type OfficeHost } from '../../../rtcu/office-fanout-job.js';
import { closeThreeBranches } from '../../../rtcu/multi-os/branches-closed.js';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-THREE-BRANCHES-CLOSED',
  title: 'Three Windows PCs hand in daily figures and Mac totals them with selective retry',
  async run(ctx) {
    // The synthetic event enters through the shipped Mac screen door. Device adapters below
    // are the outside world only: no real shop data or operating value is used here.
    let entryCalls = 0;
    const entry = createScreenEntryService({
      platform: () => 'darwin', stateRoot: () => ctx.universeRoot,
      twoComputerRun: async () => {
        entryCalls++;
        return {
          ok: true,
          card: {
            kind: 'rtcu.output-card@1', status: 'done', title: 'Synthetic branches request', app: 'Excel',
            result: 'synthetic event accepted', ref: { graph: 'scene', run: '1', node: 'branches' }, buttons: [],
            irreversible: [], evidence: { mode: 'synthetic', frameHashes: [], stopReason: 'none', startedAt: null, endedAt: null, steps: 0 },
            replay: { label: 'View process', href: '#' }, focus: { before: 'not looked at', after: 'not looked at', changed: false },
          },
        };
      },
    });
    const call = { sessionId: 'branches-scene', isLocalDesktop: true, isOperator: true } as const;
    const sentence = 'On three Windows PCs collect today’s shop figures; on this Mac total them by code and show differences';
    const prepared = await entry.prepare(call, { app: 'Excel', say: sentence });
    assert(prepared.ok, `Expected the shipped entry to prepare the sentence; observed ${JSON.stringify(prepared)}`);
    const started = await entry.run(call, { approvalId: prepared.approvalId, planHash: prepared.planHash, app: 'Excel', say: sentence });
    assert(started.ok && entryCalls === 1, `Expected one approved shipped-entry event; observed ${JSON.stringify({ started, entryCalls })}`);

    const ids = ['Shop A', 'Shop B', 'Shop C'];
    const shared = join(ctx.universeRoot, 'shared.csv');
    const third = join(ctx.universeRoot, 'third.csv');
    const csv = join(ctx.universeRoot, 'result.csv');
    const xlsx = join(ctx.universeRoot, 'result.xlsx');
    writeFileSync(shared, 'code,value\nA,10\n');
    writeFileSync(third, 'code,value\nB,20\n');
    let card = '';
    const host: OfficeHost = {
      owner: 'fixture',
      target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
      ledger: async () => ids.map(id => ({ id, tags: ['shops'] })),
      plan: async task => [{ layer: 'cim', task, readOnly: true }],
      stopped: () => false,
      screenAdmission: async () => 'needs-human',
      remoteAct: async () => { throw Error('Unexpected screen access'); },
      subCaptain: async pc => ({ status: 'done', reason: 'Finished', part: pc.id, file: pc.id === 'Shop C' ? third : shared }),
      guests: {
        fits: () => 3, owned: () => true,
        lock: { run: args => ({ status: 0, stdout: args[0] === 'list' ? `ID: 00000000-0000-0000-0000-00000000000${ids.indexOf(args[2]!) + 1}\n` : '' }),
          sh: command => ({ status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' }), dir: 'sim-locks', ttlSec: 60 },
        wake: async () => true, sleep: async () => true,
        combine: async () => { throw Error('Unexpected combine'); },
      },
      publish: async (_receipt, output) => { card = output.result; },
    };
    const receipt = await runOfficeJob({ kind: 'office-fanout', targetTags: ['shops'], task: 'Collect the shops’ daily figures',
      table: { parts: ids, csv, xlsx } }, host);
    assert.equal(receipt.status, 'failed', `expected failed summary for shared file, observed ${receipt.status}`);
    assert.ok(card.includes('Could not combine the available files'), `expected combine failure, observed ${card}`);
    assert.equal(existsSync(csv), false, 'expected no misleading CSV for shared file, observed a CSV');
    assert.equal(existsSync(xlsx), false, 'expected no misleading XLSX for shared file, observed an XLSX');
    ctx.recorder.event('shop.duplicate-file', { status: receipt.status, card });

    const a = join(ctx.universeRoot, 'a.csv'), b = join(ctx.universeRoot, 'b.csv'), c = join(ctx.universeRoot, 'c.csv');
    writeFileSync(a, 'code,cash,card,total\nA,10.10,5.20,15.30\nB,1,2,4\n');
    writeFileSync(b, 'code,cash,card,total\nA,4,6,10\nB,0,0,0\n');
    writeFileSync(c, 'code,cash,card,total\nA,2,3,5\nB,7,1,8\n');
    // Virtual device clock: the second PC disconnects during its first work request.
    let deviceTimeMs = 0;
    let disconnectedAt: number | undefined;
    let recoveredAt: number | undefined;
    let totalCard = '';
    let publishedCardId = '';
    const visits: string[] = [];
    const partialHost: OfficeHost = {
      ...host,
      subCaptain: async pc => {
        visits.push(pc.id);
        if (pc.id === 'Shop B') {
          if (disconnectedAt === undefined) disconnectedAt = deviceTimeMs;
          if (deviceTimeMs - disconnectedAt < 60_000) return { status: 'failed', reason: 'PC went offline' };
          recoveredAt = deviceTimeMs;
        }
        return { status: 'done', reason: 'Finished', file: pc.id === 'Shop A' ? a : pc.id === 'Shop B' ? b : c };
      },
      publish: async (_receipt, output) => {
        totalCard = output.result;
        publishedCardId = String((output as { id?: string }).id ?? '');
      },
    };
    const first = await closeThreeBranches('Collect today’s figures from all three shops', ['shops'], partialHost);
    assert.deepEqual([...visits].sort(), ['Shop A', 'Shop B', 'Shop C'], `expected all shops visited, observed ${visits}`);
    assert.equal(first.status, 'failed', `expected partial run status failed, observed ${first.status}`);
    assert.ok(totalCard.includes('2 of 3 shops'), `expected 2 of 3 shops, observed ${totalCard}`);
    assert.ok(totalCard.includes('A: 20.30'), `expected A: 20.30, observed ${totalCard}`);
    assert.ok(totalCard.includes('B: 12.00'), `expected B: 12.00, observed ${totalCard}`);
    assert.ok(totalCard.includes('Shop A / B: cash 1.00 + card 2.00 != total 4.00'), `expected Shop A discrepancy, observed ${totalCard}`);
    assert.ok(totalCard.includes('Shop B: PC went offline'), `expected failure reason for Shop B, observed ${totalCard}`);
    assert.ok(totalCard.includes('Retry: Ask Shop B again'), `expected retry offer for Shop B, observed ${totalCard}`);
    assert.ok(first.card.retry, 'expected retry handle on partial card');
    ctx.recorder.event('shop.partial-totals', { cardId: first.cardId, card: totalCard });

    // C2 / U1: one minute passes on the fake device clock before asking the missing PC again.
    assert.equal(disconnectedAt, 0, `expected Shop B to disconnect during its first request at 0ms, observed ${disconnectedAt}`);
    deviceTimeMs += 60_000;
    visits.length = 0;
    const [retried, retriedConcurrent] = await Promise.all([first.card.retry!.run(), first.card.retry!.run()]);
    assert.equal(retriedConcurrent.cardId, retried.cardId, 'expected concurrent retry to share the same card');
    assert.deepEqual(visits, ['Shop B'], `expected selective retry to run only Shop B once, observed ${visits}`);
    assert.equal(retried.cardId, first.cardId, 'expected retry to update the same cardId');
    assert.equal(publishedCardId, first.cardId, 'expected published card id to stay the same');
    assert.equal(retried.status, 'done', `expected completed status after retry, observed ${retried.status}`);
    assert.equal(recoveredAt, 60_000, `expected Shop B to recover at 60000ms, observed ${recoveredAt}`);
    assert.equal(recoveredAt! - disconnectedAt!, 60_000, `expected Shop B offline for 60000ms, observed ${recoveredAt! - disconnectedAt!}ms`);
    assert.ok(totalCard.includes('3 of 3 shops'), `expected 3 of 3 shops, observed ${totalCard}`);
    assert.ok(totalCard.includes('A: 30.30'), `expected A: 30.30, observed ${totalCard}`);
    assert.ok(totalCard.includes('B: 12.00'), `expected B: 12.00, observed ${totalCard}`);
    assert.equal(retried.card.retry, undefined, 'expected no retry button once all three shops succeeded');
    visits.length = 0;
    await retried.retryMissing();
    assert.deepEqual(visits, [], `expected repeated retry on complete card to start no PCs, observed ${visits}`);
    ctx.recorder.event('shop.selective-retry', { cardId: retried.cardId, card: totalCard });

    // E2: Yesterday's file is rejected and does not count toward totals.
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    utimesSync(b, yesterday, yesterday);
    const stale = await closeThreeBranches('Collect today’s figures from all three shops', ['shops'], partialHost);
    assert.equal(stale.status, 'failed', `expected failed for yesterday file, observed ${stale.status}`);
    assert.ok(totalCard.includes('2 of 3 shops'), `expected 2 of 3 shops for yesterday file, observed ${totalCard}`);
    assert.ok(totalCard.includes('Shop B: Result file is from another day'), `expected yesterday file reason, observed ${totalCard}`);
    assert.ok(totalCard.includes('A: 20.30'), `expected valid shops retained when Shop B is stale, observed ${totalCard}`);
    ctx.recorder.event('shop.yesterday-file', { status: stale.status, card: totalCard });

    // Unreadable/invalid money is rejected, never treated as 0.
    writeFileSync(b, 'code,cash,card,total\nA,unknown,0,0\n');
    const invalid = await closeThreeBranches('Collect today’s figures from all three shops', ['shops'], partialHost);
    assert.equal(invalid.status, 'failed', `expected failed for invalid money, observed ${invalid.status}`);
    assert.equal(invalid.deviceReceipts?.find(row => row.device === 'Shop B')?.status, 'failed', 'expected invalid shop device receipt to be failed');
    assert.ok(totalCard.includes('2 of 3 shops'), `expected 2 valid shops, observed ${totalCard}`);
    assert.ok(totalCard.includes('Shop B: Could not read a valid daily table'), `expected invalid shop reason, observed ${totalCard}`);
    assert.ok(totalCard.includes('A: 20.30'), `expected valid shops retained, observed ${totalCard}`);

    // E1: Duplicate physical file submitted for two shops is rejected.
    partialHost.subCaptain = async pc => ({ status: 'done', reason: 'Finished', file: pc.id === 'Shop C' ? c : a });
    const duplicate = await closeThreeBranches('Collect today’s figures from all three shops', ['shops'], partialHost);
    assert.equal(duplicate.status, 'failed', `expected duplicate files rejected, observed ${duplicate.status}`);
    assert.ok(totalCard.includes('1 of 3 shops'), `expected only Shop C included, observed ${totalCard}`);
    assert.ok(totalCard.includes('A: 5.00'), `expected Shop C total A: 5.00, observed ${totalCard}`);
    assert.ok(totalCard.includes('Shop A: Result file also belongs to another shop'), `expected duplicate reason, observed ${totalCard}`);
    assert.equal(entryCalls, 1, `Expected no second synthetic entry event during selective checks; observed ${entryCalls}`);
    ctx.recorder.event('shop.entry-and-retry', { entryCalls, cardId: retried.cardId });
    return { ok: true };
  },
}];
