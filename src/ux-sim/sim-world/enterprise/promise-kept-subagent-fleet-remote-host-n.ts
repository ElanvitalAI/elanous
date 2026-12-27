import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { runSpotHeartbeat } from '../../../kit/compute-grant/spot-cell.js';
import type { SpotSubagentPort } from '../../../kit/compute-grant/spot-subagent.js';
import { BodyLostError, createFleetPool, loadFleetPoolPolicy, type BodyFact } from '../../../worker/fleet-pool.js';

async function until(check: () => boolean, label: string) {
  for (let turn = 0; turn < 2000; turn++) {
    if (check()) return;
    await Bun.sleep(1);
  }
  throw Error(`Timed out: ${label}`);
}

function setupUniverse(root: string, room: number, seed: number, tag: string) {
  const store = new GrantStore(join(root, `promise-kept-${tag}-${room}-${seed}.sqlite`));
  const policy = loadGrantPolicy();
  const p = policy.spot!;
  let now = Date.now();
  const limits = pullPolicy(p);
  const jobs = spotJobs(store.db, limits, () => now);
  const relay = makeGrantRelay({
    store,
    policy: () => policy,
    adapters: {},
    peer: () => null,
    record() {},
    keyFor: async () => null,
    now: () => now,
  });
  const pool = loadFleetPoolPolicy();
  const cost = Math.max(pool.bodies['in-process'].rssMb, pool.subagentMemory.missingRssMb.L0) / (1 - pool.subagentMemory.headroomRatio);

  const pending: (() => void)[] = [];
  let subagentCalls = 0;
  let brainCalls = 0;

  function startHost(index: number) {
    const instanceId = `i-${String(index).padStart(8, '0')}`;
    const token = `est_${sha256(instanceId)}`;
    expectSpot(store.db, p, {
      instanceId,
      region: Object.keys(p.certificates)[0]!,
      accountId: '1'.repeat(12),
      roles: ['hand'],
      pool: 'fixture',
    }, now);
    store.db.run('UPDATE expected_cells SET token_sha256=?,expires=?,document=? WHERE instance=?',
      [sha256(token), now + p.ttl, sha256(instanceId), instanceId]);

    const doc = JSON.stringify({ instanceId });
    let alive = true;
    const call = (action: string, data?: object) => relay.handle(new Request(`https://relay.invalid/v1/spot/${action}`, {
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      method: data ? 'POST' : 'GET',
      body: data ? JSON.stringify(data) : undefined,
    }));

    const send = async (url: string, init: RequestInit): Promise<Response> => {
      if (url === 'http://169.254.169.254/latest/api/token') return new Response('imds-token');
      if (url === 'http://169.254.169.254/latest/dynamic/instance-identity/document') return new Response(doc);
      if (url === 'http://169.254.169.254/latest/dynamic/instance-identity/pkcs7') return new Response('pkcs7-fixture');
      if (url === 'https://relay.invalid/v1/spot/hello') {
        return Response.json({ token, heartbeatMs: p.heartbeat, expires: now + p.ttl, documentHash: sha256(instanceId) });
      }
      if (url.endsWith('/brain')) {
        brainCalls++;
        await new Promise<void>((resolve, reject) => {
          pending.push(resolve);
          init.signal?.addEventListener('abort', () => reject(Error('host lost')), { once: true });
        });
        return new Response('{"event":{"type":"text","delta":"Reviewed fixture."}}\n{"done":true}\n',
          { headers: { 'content-type': 'application/x-ndjson' } });
      }
      if (url.includes('/events?')) {
        return new Promise<Response>((_, reject) =>
          init.signal?.addEventListener('abort', () => reject(Error('closed')), { once: true }));
      }
      return relay.handle(new Request(url, init));
    };

    const subagent: SpotSubagentPort = {
      ready: () => true,
      async run(job, signal) {
        subagentCalls++;
        await new Promise<void>((resolve, reject) => {
          const finish = () => {
            const idx = pending.indexOf(finish);
            if (idx >= 0) pending.splice(idx, 1);
            resolve();
          };
          pending.push(finish);
          signal.addEventListener('abort', () => {
            const idx = pending.indexOf(finish);
            if (idx >= 0) pending.splice(idx, 1);
            reject(Error('host lost'));
          }, { once: true });
        });
        return {
          artifact: { sha256: sha256(`${job.id}:${instanceId}`) },
          receipt: { id: (job.steps[0] as { id: string }).id, head: 'b'.repeat(40) },
        };
      },
    };

    const runPromise = runSpotHeartbeat('https://relay.invalid', 'https://relay.invalid/v1/spot/nonce', send, {
      now: () => now,
      sleep: () => new Promise<void>(resolve => setTimeout(resolve, 2)),
      notice: () => (alive ? undefined : undefined),
      heal: {
        rows: [],
        probe: () => (alive ? 'GREEN' : 'retire'),
        ack: () => {},
        lease: () => {},
      } as never,
      subagent,
      subagents: {
        policy: pool,
        backend: 'fixture',
        subagent,
        account: () => ({ concurrency: null, factor: 1 }),
        envelope: { taskId: 'fleet-goal', description: 'Goal', prompt: 'Goal', payer: null, universe: 'test', shape: 'light' },
        body: () => ({
          id: instanceId,
          host: instanceId,
          kind: 'in-process',
          universe: 'test',
          online: true,
          freeSlots: 4,
          ramTotalMb: pool.osReserveMb + room * cost,
          ramFreeMb: room * cost,
        }),
      },
    });

    return {
      instanceId,
      call,
      stopAbruptly: async () => {
        alive = false;
        now += p.ttl + 1000;
        await runPromise.catch(() => {});
      },
      retireGracefully: async () => {
        alive = false;
        await runPromise.catch(() => {});
      },
    };
  }

  function enqueueGoal(index: number, hostId: string) {
    const id = sha256(`goal:${seed}:${tag}:${index}`).slice(0, 32);
    const job: SpotJob = {
      id,
      kind: 'fleet-goal',
      capsule: 'subagent',
      host: hostId,
      ref: 'fixture',
      head: 'a'.repeat(40),
      steps: [{ id: `g-${index}`, goal: `Goal ${index}`, model: 'hq:fixture', attempt: 1 }],
      budget: p.ttl * 4,
      deadline: now + p.ttl * 4,
      bundle_url: 'https://relay.invalid/bundle.git',
      sha256: sha256('bundle'),
      policyHash: sha256('policy'),
      version: 'fixture',
    };
    jobs.admin('enqueue', job);
    return job;
  }

  function enqueueReview(index: number, hostId: string, extra: Partial<SpotJob> = {}) {
    const id = sha256(`review:${seed}:${tag}:${index}`).slice(0, 32);
    const job: SpotJob = {
      id,
      kind: 'review',
      host: hostId,
      ref: 'fixture',
      head: 'a'.repeat(40),
      steps: [{ prompt: 'Review fixture.', backend: 'fixture', attempt: 1 }],
      budget: p.ttl * 4,
      deadline: now + p.ttl * 4,
      bundle_url: '',
      sha256: sha256('fixture'),
      policyHash: sha256('policy'),
      version: 'fixture',
      ...extra,
    };
    jobs.admin('enqueue', job);
    return job;
  }

  const leasedTickets = (ids: string[]) =>
    ids.map(id => store.db.query<{ seat: string | null; lease: string | null; expires: number; result: string | null }, [string]>(
      'SELECT seat, lease, expires, result FROM spot_jobs WHERE id=?').get(id)!);

  return {
    store,
    jobs,
    limits,
    startHost,
    enqueueGoal,
    enqueueReview,
    leasedTickets,
    subagentCalls: () => subagentCalls,
    brainCalls: () => brainCalls,
    pendingCount: () => pending.length,
    advance: (ms: number) => { now += ms; },
    release: () => pending.splice(0).forEach(fn => fn()),
    close: () => { store.close(); },
  };
}

async function verifyFleetPoolAttemptPreservation() {
  let now = 1_000_000;
  let host1Online = true;
  const poolPolicy = loadFleetPoolPolicy();
  const cost = Math.max(poolPolicy.bodies['in-process'].rssMb, poolPolicy.subagentMemory.missingRssMb.L0) / (1 - poolPolicy.subagentMemory.headroomRatio);
  const ramTotalMb = poolPolicy.osReserveMb + 4 * cost;
  const ramFreeMb = 4 * cost;
  const bodies: () => BodyFact[] = () => [
    ...(host1Online ? [{ id: 'b-1', host: 'h-1', kind: 'in-process' as const, universe: 'test', online: true, freeSlots: 4, ramTotalMb, ramFreeMb }] : []),
    { id: 'b-2', host: 'h-2', kind: 'in-process' as const, universe: 'test', online: true, freeSlots: 4, ramTotalMb, ramFreeMb },
  ];
  const notes: { taskId: string; attempts: number; ok: boolean; ranOn: string }[] = [];
  let releaseSecond!: () => void;
  const pool = createFleetPool({
    captain: 'cap',
    deliver: n => notes.push({ taskId: n.taskId, attempts: n.attempts, ok: n.ok, ranOn: n.ranOn }),
    ports: {
      bodies,
      account: () => ({ concurrency: null, factor: 1 }),
      store: (k) => `ref://${k}`,
      now: () => now,
      run: async (_env, body, ctx) => {
        if (body.host === 'h-1') {
          await new Promise<void>((_, reject) => {
            ctx.signal.addEventListener('abort', () => reject(new BodyLostError('h-1', 'offline')), { once: true });
          });
        }
        await new Promise<void>(resolve => { releaseSecond = resolve; });
        return { ok: true, output: 'done' };
      },
    },
  });
  pool.launch({ taskId: 'fp-1', description: 'd', prompt: 'p', payer: null, universe: 'test', shape: 'light' }, 'cap');
  await until(() => pool.snapshot().live === 1, 'fleet pool live');
  host1Online = false;
  now += 5_000;
  pool.tick();
  await until(() => pool.snapshot().leases.some(l => l.host === 'h-2'), 'fleet pool redispatched to h-2');
  releaseSecond();
  await pool.idle();
  const snap = pool.snapshot();
  assert.equal(snap.redispatched, 1);
  assert.equal(snap.ranOn['fp-1']?.attempts, 1);
  assert.equal(notes[0]?.attempts, 1);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SUBAGENT-FLEET-REMOTE-HOST-N',
  title: 'Shipped remote host entry runs N fleet-goal subagents, recovers host loss without burning attempts, and waits on memory refusal',
  async run(ctx) {
    const mode = process.env.ELANOUS_LLM_MODE;
    delete process.env.ELANOUS_LLM_MODE;
    try {
      // 1. Four concurrent fleet-goal subagents + abrupt host loss via shipped runSpotHeartbeat entry.
      const s = setupUniverse(ctx.universeRoot, 4, ctx.seed, 'parallel');
      let h1: ReturnType<typeof s.startHost> | undefined;
      let h2: ReturnType<typeof s.startHost> | undefined;
      try {
        const goals = Array.from({ length: 4 }, (_, i) => s.enqueueGoal(i, 'i-00000001'));
        const goalIds = goals.map(g => g.id);
        h1 = s.startHost(1);
        await until(() => s.subagentCalls() === 4 && s.pendingCount() === 4, '4 concurrent fleet-goal subagents on host 1');

        const firstLeases = s.leasedTickets(goalIds);
        assert.equal(firstLeases.every(r => r.seat === h1!.instanceId && r.lease !== null && r.result === null), true);
        assert.equal(new Set(firstLeases.map(r => r.lease)).size, 4);

        // Abrupt host loss (no park shortcut) expires leases and stops host 1.
        await h1.stopAbruptly();
        s.advance(s.limits.beat);

        // Replacement host starts via shipped runSpotHeartbeat and recovers all 4 goals once.
        h2 = s.startHost(2);
        await until(() => s.subagentCalls() === 8 && s.pendingCount() === 4, '4 recovered fleet-goal subagents on host 2');

        const secondLeases = s.leasedTickets(goalIds);
        for (let i = 0; i < 4; i++) {
          assert.equal(secondLeases[i]!.seat, h2.instanceId);
          assert.notEqual(secondLeases[i]!.lease, firstLeases[i]!.lease);
          const row = s.jobs.admin('result', goals[i]!) as { job: SpotJob; result: unknown };
          assert.equal((row.job.steps[0] as { attempt: number }).attempt, 1);
          assert.equal(row.result, null);
        }
        // The replacement seat is still authenticated: old leases must be fenced
        // independently of the lost seat's expired credentials, for every goal.
        for (let i = 0; i < 4; i++) {
          const status: number = (await h2.call('result', {
            id: goalIds[i], lease: firstLeases[i]!.lease,
            artifact: { sha256: sha256('stale-first-life') },
            receipt: { id: `stale-${i}`, head: 'c'.repeat(40) },
          })).status;
          assert.equal(status, 409, `Expected stale lease for goal ${goalIds[i]} to be rejected with 409; observed ${status}`);
          const row = s.leasedTickets([goalIds[i]!])[0]!;
          assert.equal(row.result, null, `Expected no result for goal ${goalIds[i]} after stale submission; observed ${row.result}`);
          assert.equal(row.lease, secondLeases[i]!.lease, `Expected replacement lease for goal ${goalIds[i]} to remain ${secondLeases[i]!.lease}; observed ${row.lease}`);
          const afterStale = s.jobs.admin('result', goals[i]!) as { job: SpotJob };
          assert.equal((afterStale.job.steps[0] as { attempt: number }).attempt, 1);
        }
        // Stale checkpoint from host 1 is fenced (401 after seat expiry or 409 on stale lease).
        const staleStatus = (await h1.call('checkpoint', { id: goalIds[0], lease: firstLeases[0]!.lease, park: true })).status;
        assert.equal(staleStatus === 401 || staleStatus === 409, true);

        s.release();
        await until(() => s.leasedTickets(goalIds).every(r => r.result !== null), 'all 4 recovered goals complete');
        for (const goal of goals) {
          const row = s.jobs.admin('result', goal) as { result: { seat: string; artifact: { sha256: string }; receipt: { head: string } } };
          assert.equal(row.result.seat, h2.instanceId);
          assert.equal(row.result.receipt.head, 'b'.repeat(40));
          const completed = s.jobs.admin('result', goal) as { job: SpotJob };
          assert.equal((completed.job.steps[0] as { attempt: number }).attempt, 1);
        }
        // A late result from the lost life must neither be accepted nor replace the
        // replacement's already committed result. Exercise the relay route, not submit().
        const beforeLate = s.jobs.admin('result', goals[0]!) as { result: unknown };
        const lateStatus = (await h1.call('result', {
          id: goalIds[0], lease: firstLeases[0]!.lease,
          artifact: { sha256: sha256('late-result') },
          receipt: { id: 'late-result', head: 'c'.repeat(40) },
        })).status;
        assert.ok(lateStatus === 401 || lateStatus === 409,
          `Expected late first-life result to be rejected with 401 or 409; observed ${lateStatus}`);
        const afterLate = s.jobs.admin('result', goals[0]!) as { result: unknown };
        assert.deepEqual(afterLate.result, beforeLate.result,
          `Expected the replacement result to remain unchanged after late submission; observed ${JSON.stringify(afterLate.result)} instead of ${JSON.stringify(beforeLate.result)}`);
        const afterLateJob = s.jobs.admin('result', goals[0]!) as { job: SpotJob };
        assert.equal((afterLateJob.job.steps[0] as { attempt: number }).attempt, 1);
        assert.equal(s.jobs.lease({ seat: 'fixture-third', host: '', roles: ['fleet-goal'], subagentSlots: 4 }, ['fleet-goal'], 'fixture'), null);
        assert.equal(s.subagentCalls(), 8);
        await h2.retireGracefully();
      } finally {
        await h1?.retireGracefully();
        await h2?.retireGracefully();
        s.close();
      }

      // 2. Memory admission refusal leaves Nth goal waiting unleased, then runs when room returns; L0 guards remain intact.
      const m = setupUniverse(ctx.universeRoot, 1, ctx.seed, 'memory');
      let mh: ReturnType<typeof m.startHost> | undefined;
      try {
        // Guard checks: bundle_url review and mismatched backend review must never be leased.
        const badBundle = m.enqueueReview(90, 'i-00000001', { bundle_url: 'https://storage.invalid/source' });
        const badBackend = m.enqueueReview(91, 'i-00000001', { steps: [{ prompt: 'Other', backend: 'other-fixture', attempt: 1 }] });
        const g1 = m.enqueueGoal(10, 'i-00000001');
        const g2 = m.enqueueGoal(11, 'i-00000001');
        const l0 = m.enqueueReview(92, 'i-00000001');

        mh = m.startHost(1);
        await until(() => m.subagentCalls() === 1 && m.pendingCount() === 1, 'memory-limited host runs 1st goal');
        await Bun.sleep(15);
        assert.equal(m.subagentCalls(), 1);
        assert.equal(m.leasedTickets([g2.id])[0]!.seat, null);
        assert.equal(m.leasedTickets([g2.id])[0]!.lease, null);

        m.release();
        await until(() => m.subagentCalls() === 2 && m.pendingCount() === 1, 'waiting 2nd goal starts after 1st finishes');
        m.release();
        await until(() => m.brainCalls() === 1 && m.pendingCount() === 1, 'L0 review runs through same host');
        m.release();
        await until(() => m.leasedTickets([g1.id, g2.id, l0.id]).every(r => r.result !== null), 'all valid jobs finish');
        assert.equal(m.leasedTickets([badBundle.id])[0]!.seat, null);
        assert.equal(m.leasedTickets([badBackend.id])[0]!.seat, null);
        await mh.retireGracefully();
      } finally {
        await mh?.retireGracefully();
        m.close();
      }

      // 3. FleetPool host loss preserves attempts (1, not 2).
      await verifyFleetPoolAttemptPreservation();

      ctx.recorder.event('promise-kept.remote-host-n', { concurrent: 4, recoveredOnce: true, attempts: 1, memoryWaited: true });
      return { ok: true };
    } finally {
      if (mode === undefined) delete process.env.ELANOUS_LLM_MODE;
      else process.env.ELANOUS_LLM_MODE = mode;
    }
  },
}];
