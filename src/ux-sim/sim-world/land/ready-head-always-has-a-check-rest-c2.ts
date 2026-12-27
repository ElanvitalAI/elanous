import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { rehomeOne } from '../../../land-graph/receipt-rehome.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-HEAD-ALWAYS-HAS-A-CHECK-REST-C2', title: 'Server failures retry elsewhere and stop at the limit',
  async run(ctx) {
    {
    const store = liveDeskStore(ctx.universeRoot), kinds = loadJobKinds();
    const head = 'a'.repeat(40), hosts = ['server-a', 'server-b', 'server-c'];
    let now = 1_000;
    const rehome = rehomeDesk(store, kinds, 1, () => ({ stranded: false, why: 'no same-head receipt' }), () => now);
    const ask = () => rehomeOne(rehome, 41001, head, 0, undefined, 'no same-head receipt');
    const first = ask();
    assert.equal(first.action, 'requested', 'ready head without a check is requested');
    assert.equal(ask().action, 'in-flight', 'repeated ready head does not duplicate the check');
    const launched: string[] = [];
    let available = hosts;
    const dispatch = () => dispatchOnce(store, kinds, {
      nowMs: now, runnerHost: 'desk', alive: () => true, kill: () => {},
      launch: j => { launched.push(j.host!); return process.pid; },
      room: lane => lane === 'pregate' ? available.map(host => ({ host, free: 4 })) : [],
      registryHosts: () => new Set(hosts),
    });
    for (let attempt = 1; attempt <= 3; attempt++) {
      dispatch();
      assert.equal(store.read(first.key!)?.status, 'running', `attempt ${attempt} runs`);
      finish(store, first.key!, attempt, { rc: null, why: `infra server failure ${attempt}`, failed: true }, ++now);
      now++;
      if (attempt === 1) {
        available = [];
        dispatch(); // persist the retry before the desk restarts or its soft avoidance expires
        now += 16 * 60_000;
        available = ['server-a'];
        dispatch();
        assert.deepEqual(launched, ['server-a'], 'failed server stays excluded after soft avoidance expires');
        available = hosts;
      }
    }
    assert.deepEqual(launched, ['server-a', 'server-b', 'server-c'], 'server failures retry on different servers');
    dispatch();
    assert.equal(ask().action, 'spent', 'exhausted check is not requeued by a later ready tick');
    dispatch();
    const last = store.read(first.key!);
    assert.equal(last?.status, 'failed', 'retry limit leaves a failed job');
    assert.equal(last?.result?.why, 'infra server failure 3', 'last server failure is recorded');
    assert.equal(last?.attempt, 3, 'two retries are the bound');
    assert.equal(launched.length, 3, 'no further retry is launched');
    const other = submit(store, kinds, { kind: 'pregate-light', by: 'other-requester', params: { pr: '41002', head } }, ++now).job;
    assert.equal(rehomeOne(rehome, 41002, head, 0, undefined, 'no same-head receipt').action, 'in-flight', 'ready head reuses another requester’s open check');
    available = ['server-a'];
    dispatch();
    assert.equal(store.read(other.key)?.host, 'server-a', 'other requester starts on server-a');
    finish(store, other.key, 1, { rc: null, why: 'infra other server failed', failed: true }, ++now);
    available = [];
    dispatch();
    now += 16 * 60_000;
    available = ['server-a'];
    dispatch();
    assert.equal(store.read(other.key)?.status, 'queued', 'other requester cannot retry on its failed server after avoidance expiry');
    available = ['server-b'];
    dispatch();
    assert.equal(store.read(other.key)?.host, 'server-b', 'other requester retries on a different server');
    finish(store, other.key, 2, { rc: null, why: 'infra second server failed', failed: true }, ++now);
    available = hosts;
    dispatch();
    assert.equal(store.read(other.key)?.host, 'server-c', 'other requester gets a third server');
    finish(store, other.key, 3, { rc: null, why: 'infra third server failed', failed: true }, ++now);
    dispatch();
    assert.equal(rehomeOne(rehome, 41002, head, 0, undefined, 'no same-head receipt').action, 'spent', 'other requester check stops at the retry limit');
    assert.equal(store.read(other.key)?.result?.why, 'infra third server failed', 'other requester last failure is recorded');
    assert.equal(store.read(other.key)?.attempt, 3, 'other requester has only two retries');
    ctx.recorder.event('ready-check-server-failures', { launched, last });
    }
    {
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    let now = 1000;
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    const port = rehomeDesk(store, kinds, 10, () => ({ stranded: false, why: 'available' }), () => now);
    const head = 'a'.repeat(40);
    const first = port.submit(12345, head, 'no receipt', { supply: true });
    assert.equal(first.reused, false, 'E1: ready head is submitted');
    assert.equal(port.submit(12345, head, 'no receipt', { supply: true }).key, first.key, 'E1: repeated request reuses the check');
    const hosts: string[] = [];
    const dispatch = () => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'controller', alive: () => true, kill: () => {},
      launch: j => { hosts.push(j.host ?? ''); return 123; },
      room: lane => lane === 'pregate' ? [{ host: 'alpha', free: 1 }, { host: 'beta', free: 1 }, { host: 'gamma', free: 1 }] : [],
      registryHosts: () => new Set(['alpha', 'beta', 'gamma']) });
    dispatch();
    for (let attempt = 1; attempt <= 3; attempt++) {
      finish(store, first.key, attempt, { rc: null, failed: true, why: `infra server-failure-${attempt}` }, ++now);
      dispatch();
    }
    assert.deepEqual(hosts, ['alpha', 'beta', 'gamma'], 'C1: two bounded retries use different servers');
    assert.equal(store.read(first.key)?.result?.why, 'infra server-failure-3', 'C1: final server reason is recorded');
    for (let i = 0; i < 3; i++) {
      const again = port.submit(12345, head, 'no receipt', { supply: true });
      assert.equal(again.terminal, true, 'C1: repeated requests cannot restart exhausted check');
      dispatch();
    }
    assert.deepEqual(hosts, ['alpha', 'beta', 'gamma'], 'C1: exhausted check never loops');
    assert.equal(store.read(first.key)?.result?.why, 'infra server-failure-3', 'C1: final reason survives repeat requests');
    // A second requester cannot restart an exhausted identical check either.
    const direct = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '12345', head } }, ++now);
    assert.equal(direct.requeued, false, 'C1: another requester cannot evade the retry limit');
    assert.equal(direct.job.result?.why, 'infra server-failure-3', 'C1: another requester keeps the final reason');

    // With only the failed server free, even a late dispatcher must wait, not relax back to it.
    const singleStore = fileDeskStore(join(ctx.universeRoot, 'single'), () => now);
    const one = submit(singleStore, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '12346', head } }, now);
    const singleHosts: string[] = [];
    const singleDispatch = () => dispatchOnce(singleStore, kinds, { nowMs: now, runnerHost: 'controller', alive: () => true, kill: () => {},
      launch: j => { singleHosts.push(j.host ?? ''); return 124; },
      room: lane => lane === 'pregate' ? [{ host: 'alpha', free: 1 }] : [], registryHosts: () => new Set(['alpha']) });
    singleDispatch();
    finish(singleStore, one.job.key, 1, { rc: null, failed: true, why: 'infra server-down' }, ++now);
    singleDispatch();
    now += 60 * 60_000;
    singleDispatch();
    assert.deepEqual(singleHosts, ['alpha'], 'C1: failed server is never reused even after avoidance softens');
    assert.equal(singleStore.read(one.job.key)?.status, 'queued', 'C1: retry waits for another server');

    const manualStore = fileDeskStore(join(ctx.universeRoot, 'manual'), () => now);
    const ask = () => submit(manualStore, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '12347', head } }, now);
    const manual = ask();
    const manualHosts: string[] = [];
    const manualDispatch = () => dispatchOnce(manualStore, kinds, { nowMs: now, runnerHost: 'controller', alive: () => true, kill: () => {},
      launch: j => { manualHosts.push(j.host ?? ''); return 125; },
      room: lane => lane === 'pregate' ? [{ host: 'alpha', free: 1 }] : [], registryHosts: () => new Set(['alpha']) });
    manualDispatch();
    finish(manualStore, manual.job.key, 1, { rc: null, failed: true, why: 'infra server-down' }, ++now);
    assert.equal(ask().requeued, true, 'C1: requester may ask for a retry before the limit');
    now += 60 * 60_000;
    manualDispatch();
    assert.deepEqual(manualHosts, ['alpha'], 'C1: requester retry also excludes the failed server');
    assert.deepEqual({ hosts, reason: store.read(first.key)?.result?.why, requeued: direct.requeued, singleHosts, manualHosts }, { hosts: ['alpha', 'beta', 'gamma'], reason: 'infra server-failure-3', requeued: false, singleHosts: ['alpha'], manualHosts: ['alpha'] }, 'C1: bounded retries use another server, preserve the reason, and do not loop');
    ctx.recorder.event('checks', { hosts, reason: store.read(first.key)?.result?.why });
    }
    return { ok: true };
  },
}];
