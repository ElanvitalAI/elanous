import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, submit, dispatchOnce, finish } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { pickLandPregateReceipt } from '../../../cli/land-graph-cli.js';
import { indexPregateReceiptDirs } from '../../../kit/receipt/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-TIMEOUT-RED-INFRA', title: 'Pregate timeout and host environment retry',
  async run(ctx) {
    const root = ctx.universeRoot, head = 'a'.repeat(40), now = Date.now();
    const kinds = loadJobKinds(), store = fileDeskStore(root, () => now);
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '42', head } }, now);
    const dispatch = (hosts: string[]) => dispatchOnce(store, kinds, { nowMs: now + 1000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => process.pid, room: lane => lane === 'pregate' ? hosts.map(host => ({ host, free: 1, tscSlots: 1 })) : [] });
    dispatch(['host-a']);
    const payload = { head, focused: ['src/a.test.ts'], steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 124 }], focusedRaw: '1 pass\n0 fail\n', changedTscRaw: '', failure: 'changed-tsc' };
    const run = (j: NonNullable<ReturnType<typeof store.read>>, p: object) => runPregateLightJob(j, { stateRoot: root, seatState: root, timeoutMs: 1000, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(p)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
    const result = run(store.read(job.key)!, payload);
    assert.ok('receiptPath' in result && result.receiptPath);
    assert.equal(JSON.parse(readFileSync(result.receiptPath!, 'utf8')).infra_red, true);
    assert.ok('failed' in result && result.failed);
    finish(store, job.key, 1, result as Parameters<typeof finish>[3], now + 1000);
    dispatch(['host-a', 'host-b']);
    const retry = store.read(job.key)!;
    assert.equal(retry.host, 'host-b');
    assert.equal(retry.params.failed_host, 'host-a');
    assert.equal(retry.infraAttempts, 1);
    const second = run(retry, payload);
    assert.ok('why' in second && second.why?.includes('infra-red exhausted'));
    finish(store, job.key, 2, second as Parameters<typeof finish>[3], now + 1000);
    dispatch(['host-a', 'host-b']);
    assert.equal(store.read(job.key)!.status, 'failed');
    assert.equal(submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '42', head } }, now + 2000).requeued, false);
    const mixed = run({ ...retry, params: { ...retry.params, pr: '43' } }, { ...payload, steps: [{ name: 'focused', exit: 1 }, { name: 'changed-tsc', exit: 124 }], failure: 'focused' });
    assert.ok('rc' in mixed && mixed.rc === 1 && !('failed' in mixed && mixed.failed));
    const tsc = run({ ...retry, params: { ...retry.params, pr: '45' } }, { ...payload, changedTscRaw: 'src/x.ts(1,1): error TS2322: bad' });
    assert.ok('rc' in tsc && tsc.rc === 1 && !('failed' in tsc && tsc.failed));
    const ratchet = run({ ...retry, params: { ...retry.params, pr: '46' } }, { ...payload, steps: [...payload.steps, { name: 'ratchet', exit: 1 }] });
    assert.ok('rc' in ratchet && ratchet.rc === 1 && !('failed' in ratchet && ratchet.failed));
    const other = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '44', head } }, now + 2000).job;
    dispatch(['host-a']);
    const first = run(store.read(other.key)!, payload);
    finish(store, other.key, 1, first as Parameters<typeof finish>[3], now + 1000);
    dispatch(['host-a', 'host-b']);
    const retryGreen = store.read(other.key)!;
    assert.equal(retryGreen.host, 'host-b');
    const green = run(retryGreen, { head, focused: ['src/a.test.ts'], steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }], focusedRaw: '1 pass\n0 fail\n' });
    assert.ok('rc' in green && green.rc === 0);
    const selected = pickLandPregateReceipt(44, head, root, root, indexPregateReceiptDirs(root, 'PREGATE-GREEN').get(44) ?? [], []);
    assert.equal(selected?.host, 'host-b');
    return { ok: true };
  },
}];
