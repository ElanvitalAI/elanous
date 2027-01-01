import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-E2E0B050-4762-1-REST-REMAINING',
  title: 'Queue reports only evidence-supported causes',
  async run(ctx) {
    const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const at = Date.parse('2026-12-23T01:00:00Z');
    const params = (pr: number) => ({ pr: String(pr), head: String(pr).repeat(20), merged: 'true' });
    const base = { nowMs: at + 1000, runnerHost: 'hq', alive: () => true, kill: () => {},
      room: () => [{ host: 'vm1', free: 1, tags: [] }], registryHosts: () => new Set(['vm1']) };
    const store = fileDeskStore(join(ctx.universeRoot, 'ordinary'));
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: params(44) }, at).job;
    const ordinary = dispatchOnce(store, kinds, { ...base, launch: () => { store.write({ ...store.read(job.key)!, status: 'queued' }); return 7; } });
    assert.deepEqual(ordinary.waiting?.map(w => w.why), ['queue cause unknown']);
    assert.equal(ordinary.queued['pregate-light']?.count, 1);

    const claims = fileDeskStore(join(ctx.universeRoot, 'claims'));
    submit(claims, kinds, { kind: 'pregate-light', by: 'JUDGE', params: params(11) }, at);
    const target = submit(claims, kinds, { kind: 'pregate-light', by: 'JUDGE', params: params(12) }, at + 1).job;
    const claimed = dispatchOnce(claims, kinds, { ...base, claimKey: target.key, launch: () => 8 });
    assert.deepEqual(claimed.waiting?.map(w => w.why), ['reserved by inline claim', 'vm1: room-0 (available 0, need 1)']);

    const changed = fileDeskStore(join(ctx.universeRoot, 'changed-claim'));
    const peer = submit(changed, kinds, { kind: 'pregate-light', by: 'JUDGE', params: params(21) }, at).job;
    const next = submit(changed, kinds, { kind: 'pregate-light', by: 'JUDGE', params: params(22) }, at + 1).job;
    const changedReport = dispatchOnce(changed, kinds, { ...base, claimKey: next.key,
      room: () => [{ host: 'vm1', free: 2, tags: [] }],
      launch: () => { changed.write({ ...changed.read(peer.key)!, updatedAt: '2026-12-23T01:00:01.000Z' }); return 10; } });
    assert.deepEqual(changedReport.waiting?.map(w => w.why), ['queue cause unknown']);

    const priority = fileDeskStore(join(ctx.universeRoot, 'priority'));
    for (const pr of [11, 12, 13, 14]) submit(priority, kinds, { kind: 'pregate-light', by: 'JUDGE', params: params(pr) }, at + pr);
    submit(priority, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { ...params(13), p0: '1' } }, at + 20);
    const report = dispatchOnce(priority, kinds, { ...base, launch: () => 9 });
    assert.deepEqual(report.launched.map(l => priority.read(l.key)?.params.pr), ['13']);
    assert.equal(priority.list().length, 4);
    ctx.recorder.event('queue-causes', { ordinary: ordinary.waiting?.map(w => w.why), inline: claimed.waiting?.map(w => w.why), first: '13' });
    return { ok: true };
  },
}];
