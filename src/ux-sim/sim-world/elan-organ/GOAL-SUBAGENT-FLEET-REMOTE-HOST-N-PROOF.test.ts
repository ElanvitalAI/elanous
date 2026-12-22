import { afterEach, beforeEach, expect, test } from 'bun:test';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { remoteSubagentHost } from '../../../kit/compute-grant/spot-subagent-host.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import rows from '../../worlds/expect/elan-organ/subagent-fleet-remote-host-n.json';

// Same-process isolation: an earlier file can leave ELANOUS_LLM_MODE set, which answers the review with the
// test fake instead of the relayed /brain transport this scene measures.
let llmMode: string | undefined;
beforeEach(() => { llmMode = process.env.ELANOUS_LLM_MODE; delete process.env.ELANOUS_LLM_MODE; });
afterEach(() => { if (llmMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = llmMode; });

function scene(room: number) {
  const store = new GrantStore(':memory:'), policy = loadGrantPolicy(), p = policy.spot!;
  let now = Date.now();
  const limits = pullPolicy(p), jobs = spotJobs(store.db, limits, () => now);
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, peer: () => null,
    record() {}, keyFor: async () => null, now: () => now });
  const pool = loadFleetPoolPolicy();
  // Main's subagent memory admission reserves max(in-process RSS, unmeasured L0 reservation) under a headroom ratio.
  const cost = Math.max(pool.bodies['in-process'].rssMb, pool.subagentMemory.missingRssMb.L0) / (1 - pool.subagentMemory.headroomRatio);
  const pending: (() => void)[] = [], entered: (() => void)[] = [];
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
        entered.splice(0).forEach(fn => fn());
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
        ramTotalMb: pool.osReserveMb + room * cost, ramFreeMb: room * cost }),
    });
    hosts.push(worker);
    return { worker, instanceId, call, heartbeat: () => call('heartbeat', {
      instanceId, documentHash: sha256(instanceId), ...worker.ticket() }) };
  }
  const first = host(1);
  function enqueue(index: number, extra: Partial<SpotJob> = {}) {
    const job: SpotJob = { id: sha256(String(index)).slice(0, 32), kind: 'review', host: first.instanceId,
      ref: 'fixture', head: 'a'.repeat(40), steps: [{ prompt: 'Review supplied text.', backend: 'fixture', attempt: 1 }],
      budget: p.ttl, deadline: now + p.ttl, bundle_url: '', sha256: sha256('fixture'), policyHash: sha256('policy'), version: 'fixture', ...extra };
    jobs.admin('enqueue', job); return job;
  }
  async function started(count: number) {
    while (brainCalls < count) await new Promise<void>(resolve => entered.push(resolve));
  }
  return { first, host, enqueue, jobs, started, limits, advance: (ms: number) => { now += ms; },
    release: () => pending.splice(0).forEach(fn => fn()),
    close: () => { hosts.forEach(h => h.close()); store.close(); } };
}

// 출처: user contract — one remote host, four simultaneous subagents.
test('elan-organ/remote-host-loss: four subagents, all leases renewed, loss requeues each once without attempt burn', async () => {
  const expected = rows.entries['elan-organ/remote-host-loss'];
  const s = scene(4);
  try {
    const jobs = Array.from({ length: 4 }, (_, i) => s.enqueue(i));
    await s.first.worker.tick(null); await s.started(4);
    expect(s.first.worker.ticket()?.tickets.length).toBe(expected.live);
    const old = s.first.worker.ticket()!.tickets;
    s.advance(s.limits.beat);
    expect((await s.first.heartbeat()).status).toBe(200);
    s.advance(s.limits.ttl - s.limits.beat);
    for (const ticket of old) expect(s.jobs.owned({ seat: s.first.instanceId, host: '', roles: [] }, ticket.id, ticket.lease)).toBeTruthy();
    s.first.worker.close(); s.advance(s.limits.beat);
    const next = s.host(2);
    await next.worker.tick(null); await s.started(8);
    expect(new Set(next.worker.ticket()!.tickets.map(t => t.id))).toEqual(new Set(jobs.map(j => j.id)));
    for (const job of jobs) {
      expect(s.jobs.admin('result', job)).toMatchObject({ job: { steps: [{ attempt: expected.attempt }] }, result: null });
    }
    expect(s.jobs.lease({ seat: 'fixture-other', host: '', roles: ['review'] }, ['review'], 'fixture')).toBeNull();
    expect((await s.first.call('checkpoint', { ...old[0], park: true })).status).toBe(expected.staleStatus);
    s.release();
    while (next.worker.ticket()) await Bun.sleep(0);
    for (const job of jobs) expect(s.jobs.admin('result', job)).toMatchObject({
      result: { seat: next.instanceId, receipt: { steps: [{ rc: 0, stdout: 'Reviewed fixture.' }] } },
    });
  } finally { s.close(); }
});

test('elan-organ/remote-host-memory: refused Nth remains unleased, then runs after room returns', async () => {
  const expected = rows.entries['elan-organ/remote-host-memory'];
  const s = scene(1);
  try {
    s.enqueue(9, { bundle_url: 'https://storage.invalid/source' });
    s.enqueue(10, { steps: [{ prompt: 'Other backend.', backend: 'other-fixture' }] });
    const first = s.enqueue(0), second = s.enqueue(1);
    await s.first.worker.tick(null); await s.started(1);
    await s.first.worker.tick(null);
    expect(s.first.worker.ticket()?.tickets.length).toBe(expected.live);
    expect(s.jobs.admin('result', second)).toMatchObject({ result: null });
    const before = s.first.worker.ticket()!.tickets[0]!;
    expect(before.id).toBe(first.id);
    s.release();
    while (s.first.worker.ticket()) await Bun.sleep(0);
    await s.first.worker.tick(null); await s.started(2);
    expect(s.first.worker.ticket()!.tickets[0]!.id).toBe(second.id);
    expect(s.jobs.admin('result', second)).toMatchObject({ job: { steps: [{ attempt: expected.attempt }] }, result: null });
    s.release();
    while (s.first.worker.ticket()) await Bun.sleep(0);
  } finally { s.close(); }
});
