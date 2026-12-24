import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { remoteSubagentHost } from '../../../kit/compute-grant/spot-subagent-host.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

async function review(steps: number) {
  const old = process.env.ELANOUS_LLM_MODE;
  delete process.env.ELANOUS_LLM_MODE;
  const store = new GrantStore(':memory:'), policy = loadGrantPolicy(), p = policy.spot!, now = Date.now();
  const jobs = spotJobs(store.db, pullPolicy(p), () => now);
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, peer: () => null, record() {}, keyFor: async () => null, now: () => now });
  const instanceId = 'i-00000001', token = 'est_' + sha256(instanceId), pool = loadFleetPoolPolicy();
  const cost = Math.max(pool.bodies['in-process'].rssMb, pool.subagentMemory.missingRssMb.L0) / (1 - pool.subagentMemory.headroomRatio);
  expectSpot(store.db, p, { instanceId, region: Object.keys(p.certificates)[0]!, accountId: '1'.repeat(12), roles: ['hand'], pool: 'fixture' }, now);
  store.db.run('UPDATE expected_cells SET token_sha256=?,expires=?,document=? WHERE instance=?', [sha256(token), now + p.ttl, sha256(instanceId), instanceId]);
  const job: SpotJob = { id: sha256('job').slice(0, 32), kind: 'review', host: instanceId, ref: 'fixture', head: 'a'.repeat(40),
    steps: Array.from({ length: steps }, (_, i) => ({ prompt: `Review ${i}`, backend: 'fixture', attempt: 1 })),
    budget: p.ttl, deadline: now + p.ttl, bundle_url: '', sha256: sha256('fixture'), policyHash: sha256('policy'), version: 'fixture' };
  jobs.admin('enqueue', job);
  let calls = 0;
  const send = async (url: string, init: RequestInit) => {
    if (url.endsWith('/brain')) { calls++; return new Response('{"event":{"type":"text","delta":"Reviewed fixture."}}\n{"done":true}\n', { headers: { 'content-type': 'application/x-ndjson' } }); }
    if (url.includes('/events?')) return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(Error('closed')), { once: true }));
    return relay.handle(new Request(url, init));
  };
  const worker = remoteSubagentHost('https://relay.invalid', token, send, {
    policy: pool, backend: 'fixture', account: () => ({ concurrency: null, factor: 1 }),
    envelope: { taskId: 'review', description: 'Review', prompt: 'Review', payer: null, universe: 'test', shape: 'light' },
    body: () => ({ id: instanceId, host: instanceId, kind: 'in-process', universe: 'test', online: true, ramTotalMb: pool.osReserveMb + cost, ramFreeMb: cost, freeSlots: 1 }),
  });
  try {
    await worker.tick(null);
    for (let i = 0; i < 200; i++) { await Bun.sleep(5); if (calls && !worker.ticket()) break; }
    const result = jobs.admin('result', job) as { result: { receipt: { steps: unknown[] } } | null };
    return { calls, steps: result.result?.receipt.steps.length ?? 0 };
  } finally { worker.close(); store.close(); if (old === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = old; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49985', title: 'Remote review receipts include every leased step',
  async run() {
    const failures: string[] = [];
    for (const n of [1, 2]) {
      const actual = await review(n), expected = { calls: n, steps: n };
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`review-${n}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
