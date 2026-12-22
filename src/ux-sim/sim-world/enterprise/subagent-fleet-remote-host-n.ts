// Main already implements this contract. Fake transport and clock drive the real relay,
// pull lanes, AgentRegistry, brain client, fleet-pool admission and SQLite lease store.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { remoteSubagentHost } from '../../../kit/compute-grant/spot-subagent-host.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';

function scene(root: string, room: number, seed: number) {
  const store = new GrantStore(join(root, `host-${room}.sqlite`)), policy = loadGrantPolicy(), p = policy.spot!;
  let now = Date.now();
  const limits = pullPolicy(p), jobs = spotJobs(store.db, limits, () => now);
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, peer: () => null,
    record() {}, keyFor: async () => null, now: () => now });
  const pool = loadFleetPoolPolicy();
  // Main's subagent memory admission reserves max(in-process RSS, unmeasured L0 reservation) under a headroom ratio.
  const cost = Math.max(pool.bodies['in-process'].rssMb, pool.subagentMemory.missingRssMb.L0) / (1 - pool.subagentMemory.headroomRatio);
  const pending: (() => void)[] = [];
  let brainCalls = 0;
  const hosts: ReturnType<typeof remoteSubagentHost>[] = [];
  function host(index: number) {
    const instanceId = 'i-' + String(index).padStart(8, '0'), token = 'est_' + sha256(instanceId);
    expectSpot(store.db, p, { instanceId, region: Object.keys(p.certificates)[0]!,
      accountId: '1'.repeat(12), roles: ['hand'], pool: 'fixture' }, now);
    store.db.run('UPDATE expected_cells SET token_sha256=?,expires=?,document=? WHERE instance=?',
      [sha256(token), now + p.ttl, sha256(instanceId), instanceId]);
    const call = (action: string, data?: object) => relay.handle(new Request('https://relay.invalid/v1/spot/' + action, {
      headers: { authorization: 'Bearer ' + token }, method: data ? 'POST' : 'GET', body: JSON.stringify(data) }));
    const send = async (url: string, init: RequestInit) => {
      if (url.endsWith('/brain')) {
        brainCalls++;
        await new Promise<void>((resolve, reject) => {
          pending.push(resolve);
          init.signal?.addEventListener('abort', () => reject(Error('host lost')), { once: true });
        });
        return new Response('{"event":{"type":"text","delta":"Reviewed fixture."}}\n{"done":true}\n',
          { headers: { 'content-type': 'application/x-ndjson' } });
      }
      if (url.includes('/events?')) return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener('abort', () => reject(Error('closed')), { once: true }));
      return relay.handle(new Request(url, init));
    };
    const worker = remoteSubagentHost('https://relay.invalid', token, send, {
      policy: pool, backend: 'fixture', account: () => ({ concurrency: null, factor: 1 }),
      envelope: { taskId: 'review', description: 'Review', prompt: 'Review', payer: null, universe: 'test', shape: 'light' },
      body: () => ({ id: instanceId, host: instanceId, kind: 'in-process', universe: 'test', online: true,
        freeSlots: 4, ramTotalMb: pool.osReserveMb + room * cost, ramFreeMb: room * cost }),
    });
    hosts.push(worker);
    return { worker, instanceId, call, heartbeat: () => call('heartbeat', {
      instanceId, documentHash: sha256(instanceId), ...worker.ticket() }) };
  }
  const first = host(1);
  function enqueue(index: number, extra: Partial<SpotJob> = {}) {
    const job: SpotJob = { id: sha256(`${seed}:${index}`).slice(0, 32), kind: 'review', host: first.instanceId,
      ref: 'fixture', head: 'a'.repeat(40), steps: [{ prompt: 'Review supplied text.', backend: 'fixture', attempt: 1 }],
      budget: p.ttl, deadline: now + p.ttl, bundle_url: '', sha256: sha256('fixture'), policyHash: sha256('policy'), version: 'fixture', ...extra };
    jobs.admin('enqueue', job); return job;
  }
  async function started(count: number) {
    await until(() => brainCalls === count, `brain calls reach ${count}`);
  }
  return { first, host, enqueue, jobs, started, limits, store, calls: () => brainCalls, advance: (ms: number) => { now += ms; },
    release: () => pending.splice(0).forEach(fn => fn()),
    close: () => { hosts.forEach(h => h.close()); store.close(); } };
}


async function until(check: () => boolean, label: string) {
  for (let turn = 0; turn < 2000; turn++) {
    if (check()) return;
    await Bun.sleep(1);
  }
  throw Error(`Timed out: ${label}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-FLEET-REMOTE-HOST-N',
  title: 'Four pull subagents share one host and recover host loss',
  async run(ctx) {
    const mode = process.env.ELANOUS_LLM_MODE;
    delete process.env.ELANOUS_LLM_MODE;
    try {
      const s = scene(ctx.universeRoot, 4, ctx.seed);
      try {
        const goals = Array.from({ length: 4 }, (_, i) => s.enqueue(i));
        await s.first.worker.tick(null);
        await s.started(4);
        const old = s.first.worker.ticket()!.tickets;
        assert.equal(old.length, 4);
        assert.equal(s.calls(), 4); // Responses are held: all four agents are concurrently working.
        assert.equal(new Set(old.map(t => t.id)).size, 4);
        for (const t of old) assert.ok(s.jobs.owned({ seat: s.first.instanceId, host: '', roles: [] }, t.id, t.lease));
        // Placement's four-slot cap also holds when polled again while all four are busy.
        await s.first.worker.tick(null);
        assert.equal(s.calls(), 4);
        s.advance(s.limits.beat);
        assert.equal((await s.first.heartbeat()).status, 200);
        s.advance(s.limits.ttl - s.limits.beat);
        for (const t of old) assert.ok(s.jobs.owned({ seat: s.first.instanceId, host: '', roles: [] }, t.id, t.lease));
        // Abrupt loss: no park/requeue shortcut; the real lease expiry enables recovery.
        s.first.worker.close();
        s.advance(s.limits.beat);
        const next = s.host(2);
        await next.worker.tick(null);
        await s.started(8);
        const recovered = next.worker.ticket()!.tickets;
        assert.equal(recovered.length, 4);
        assert.deepEqual(new Set(recovered.map(t => t.id)), new Set(goals.map(g => g.id)));
        for (const t of recovered) {
          assert.ok(s.jobs.owned({ seat: next.instanceId, host: '', roles: [] }, t.id, t.lease));
          assert.notEqual(t.lease, old.find(o => o.id === t.id)!.lease);
        }
        for (const goal of goals) {
          const row = s.jobs.admin('result', goal) as { job: SpotJob; result: unknown };
          assert.equal((row.job.steps[0] as { attempt: number }).attempt, 1);
          assert.equal(row.result, null);
        }
        assert.equal(s.jobs.lease({ seat: 'fixture-other', host: '', roles: ['review'] }, ['review'], 'fixture'), null);
        for (const t of old) assert.equal((await s.first.call('checkpoint', { ...t, park: true })).status, 409);
        s.release();
        await until(() => !next.worker.ticket(), 'replacement completes');
        for (const goal of goals) {
          const row = s.jobs.admin('result', goal) as { result: { seat: string; receipt: { steps: unknown[] } } };
          assert.equal(row.result.seat, 'i-00000002');
          assert.deepEqual(row.result.receipt.steps, [{ rc: 0, stdout: 'Reviewed fixture.', stderr: '' }]);
        }
        await next.worker.tick(null);
        assert.equal(s.jobs.lease({ seat: 'fixture-third', host: '', roles: ['review'] }, ['review'], 'fixture'), null);
        assert.equal(s.calls(), 8);
        ctx.recorder.event('remote-host.parallel-and-loss', { live: old.length, recovered: recovered.length, brainCalls: s.calls(), attempt: 1, staleStatus: 409 });
      } finally { s.close(); }
      const m = scene(ctx.universeRoot, 1, ctx.seed);
      try {
        const first = m.enqueue(10), waiting = m.enqueue(11);
        await m.first.worker.tick(null);
        await m.started(1);
        await m.first.worker.tick(null);
        assert.equal(m.first.worker.ticket()!.tickets.length, 1);
        assert.equal(m.first.worker.ticket()!.tickets[0]!.id, first.id);
        assert.equal(m.calls(), 1);
        assert.deepEqual(m.store.db.query('SELECT seat, lease FROM spot_jobs WHERE id=?').get(waiting.id), { seat: null, lease: null });
        m.release();
        await until(() => !m.first.worker.ticket(), 'first memory-limited job completes');
        await m.first.worker.tick(null);
        await m.started(2);
        assert.equal(m.first.worker.ticket()!.tickets[0]!.id, waiting.id);
        const row = m.jobs.admin('result', waiting) as { job: SpotJob };
        assert.equal((row.job.steps[0] as { attempt: number }).attempt, 1);
        m.release();
        await until(() => !m.first.worker.ticket(), 'waiting job completes');
        ctx.recorder.event('remote-host.memory-wait', { live: 1, waitingUnleased: true, completed: m.calls(), attempt: 1 });
      } finally { m.close(); }
      return { ok: true };
    } finally {
      if (mode === undefined) delete process.env.ELANOUS_LLM_MODE;
      else process.env.ELANOUS_LLM_MODE = mode;
    }
  },
}];
