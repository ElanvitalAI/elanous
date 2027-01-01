import { expect, test } from 'bun:test';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { makePullReceiptUpload } from '../../../kit/gate-desk/pull.js';

test('supervisors/GOAL-SPOT-GW-PULL-ENVELOPE-PROOF · park, kill and stale result at the grant front door', async () => {
  const store = new GrantStore(':memory:');
  try {
    let now = Date.now();
    const policy = loadGrantPolicy(), p = policy.spot!, limits = pullPolicy(p);
    const jobs = spotJobs(store.db, limits, () => now);
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null,
      peer: () => 'sim', record: () => {}, now: () => now });
    function worker(n: number) {
      const instanceId = 'i-' + String(n).repeat(8), token = 'est_' + sha256(instanceId);
      expectSpot(store.db, p, { instanceId, pool: 'sim', region: Object.keys(p.certificates)[0]!,
        accountId: '1'.repeat(12), roles: ['pregate'] }, now);
      store.db.run('UPDATE expected_cells SET token_sha256=?, expires=?, document=? WHERE instance=?',
        [sha256(token), now + p.ttl, sha256(instanceId), instanceId]);
      const call = (action: string, body?: object) => relay.handle(new Request('https://relay.invalid/v1/spot/' + action, {
        headers: { authorization: 'Bearer ' + token }, method: body ? 'POST' : 'GET', body: JSON.stringify(body) }));
      return { instanceId, call, claim: async () => await (await call('lease?roles=pregate')).json() as SpotJob & { lease: string; checkpoint: unknown } };
    }
    const a = worker(1), b = worker(2), c = worker(3);
    const job: SpotJob = { id: 'a'.repeat(32), host: a.instanceId, ref: 'refs/pull/1/head', head: 'b'.repeat(40),
      kind: 'pregate', version: 'sim', policyHash: sha256('policy'), bundle_url: 'https://storage.invalid/job',
      sha256: sha256('job'), steps: [{ jobKey: 'pregate-light:1', attempt: 1 }], deadline: now + p.ttl, budget: p.ttl };
    const { id } = job; jobs.admin('enqueue', job);
    expect((await relay.handle(new Request('https://relay.invalid/v1/spot/lease'))).status).toBe(401);
    const first = await a.claim();
    expect(first.id).toBe(job.id);
    expect((await b.call('checkpoint', { id, lease: first.lease, park: true })).status).toBe(409);
    const receipt = makePullReceiptUpload({ ...job, jobKey: 'pregate-light:1', attempt: 1 },
      { stdout: 'passed', stderr: '', rc: 0, ms: 5 });
    const ticket = { id, lease: first.lease };
    expect((await a.call('checkpoint', { ...ticket, park: true, receipt: 'progress' })).ok).toBe(true);
    const second = await b.claim();
    expect(second.checkpoint).toMatchObject({ receipt: 'progress' });
    now += limits.beat;
    expect((await b.call('heartbeat', { id, lease: second.lease, instanceId: b.instanceId, documentHash: sha256(b.instanceId) })).ok).toBe(true);
    now += limits.ttl - limits.beat;
    expect(jobs.owned({ seat: b.instanceId, host: '', roles: [] }, job.id, second.lease)).toBeTruthy();
    now += limits.beat;
    expect(jobs.owned({ seat: b.instanceId, host: '', roles: [] }, job.id, second.lease)).toBeNull();
    const third = await c.claim();
    expect(third.id).toBe(job.id);
    expect((await b.call('result', { id, lease: second.lease, receipt })).status).toBe(409);
    jobs.admin('event', { ...job, event: 'drain' });
    expect(await (await c.call('events?id=' + id + '&lease=' + third.lease)).json()).toBe('drain');
    const upload = { id, lease: third.lease, receipt };
    expect((await c.call('result', { ...upload, receipt: { ...receipt, stdout: 'changed' } })).status).toBe(409);
    expect((await c.call('result', upload)).ok).toBe(true);
    expect((await c.call('result', upload)).status).toBe(409);
    expect(jobs.admin('result', job)).toMatchObject({ result: { id, seat: c.instanceId, receipt } });
    const other = { ...job, id: 'e'.repeat(32) };
    jobs.admin('enqueue', other);
    const last = await a.claim();
    jobs.admin('event', { id: last.id, event: 'cancel' });
    expect((await a.call('result', { id: last.id, lease: last.lease, receipt: { ...receipt, id: last.id } })).status).toBe(409);
    now += limits.ttl;
    expect(jobs.lease({ seat: b.instanceId, host: b.instanceId, roles: ['pregate'] }, ['pregate'])).toBeNull();
  } finally { store.close(); }
});

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { JobInput, SpotResult } from '../../../kit/compute-grant/spot-hq.js';
import type { PregatePullEnvelope } from '../../../kit/gate-desk/pull.js';

test('same detached transcript gives the SSH verdict through gateway placement without SSH or git push', () => {
  const head = 'd'.repeat(40);
  function scene(gateway: boolean, rc: number) {
    const root = mkdtempSync(join(tmpdir(), 'desk-spot-'));
    try {
      const seatState = join(root, 'seat');
      mkdirSync(seatState);
      const store = liveDeskStore(root);
      const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'TEST', params: { pr: '48508', head } }, Date.now()).job;
      store.write({ ...job, status: 'running', host: 'worker', startedAt: new Date().toISOString() });
      const stdout = ['__GATE_DESK_PREGATE_BEGIN__', JSON.stringify({ head, steps: [
        { name: 'diff-check', exit: 0 }, { name: 'focused', exit: rc }, { name: 'changed-tsc', exit: 0 },
      ] }), '__GATE_DESK_PREGATE_END__'].join('\n');
      const stderr = '\n__GATE_REMOTE_RC=' + rc + '\n';
      let hops = 0, envelope: JobInput | undefined;
      const runner: GateRemoteRunner = {
        local: (_, args) => {
          if (args[0] === 'push') hops++;
          return { rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : head, stderr: '' };
        },
        ssh: (_, script) => {
          hops++;
          const id = store.read(job.key)!.remoteRun!.id;
          return { rc: 0, stderr: '', stdout: script.includes('END_' + id) ? id :
            rc + ' 123\n' + stdout.length + ' ' + stderr.length + '\n' + stdout + stderr };
        },
      };
      const boundary = { seatState, runner, pull: false, gateway: gateway ? {
        enqueue(_repo: string, input: JobInput) { envelope = input; },
        result(id: string): SpotResult {
          const step = envelope!.steps[0] as PregatePullEnvelope;
          expect(step.id).toBe(id);
          const receipt = makePullReceiptUpload(step, { stdout, stderr, rc, ms: 123 });
          return { job: envelope as SpotJob, expired: false, result: { receipt, seat: 'replacement' } };
        },
      } : undefined };
      const run = () => runJobOnce(root, job.key, Date.now, { expectedAttempt: 1, pregateBoundary: boundary });
      expect(run()?.remoteRun?.transport).toBe(gateway ? 'gateway' : undefined);
      const status = run()?.status;
      expect(hops === 0).toBe(gateway);
      return status;
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  for (const rc of [0, 1]) {
    const old = scene(false, rc);
    expect(old).toBe(rc ? 'failed' : 'done');
    expect(scene(true, rc)).toBe(old);
  }
});

import { copyFileSync, writeFileSync } from 'node:fs';
import { gitText, bundleHash } from '../../../kit/compute-grant/spot-hq.js';
import { harvestGateway } from '../../../kit/fleet-conductor/spot-harvest.js';
import { liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { parseBatchOut, shipBranchOf } from '../../../kit/fleet-conductor/index.js';

test('fleet result is path checked before HQ pushes to its remote and opens the PR', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-fleet-'));
  try {
    const worker = join(root, 'worker'), origin = join(root, 'forge'), file = join(root, 'return.bundle');
    const git = (...args: string[]) => gitText(root, args);
    const policy = loadFleetConductorPolicy();
    const commit = (repo: string) => gitText(repo, ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'change']);
    git('init', '-b', policy.ship.base);
    writeFileSync(join(root, 'input'), 'before');
    git('add', 'input'); commit(root);
    const head = git('rev-parse', 'HEAD');
    git('init', '--bare', origin);
    git('remote', 'add', policy.ship.remote, origin);
    git('push', '-q', policy.ship.remote, policy.ship.base);
    git('clone', '-q', root, worker);
    const work = (...args: string[]) => gitText(worker, args);
    work('remote', 'remove', 'origin');
    work('switch', '-c', 'spot-result');
    writeFileSync(join(worker, 'input'), 'after');
    work('add', 'input'); commit(worker);
    const tip = work('rev-parse', 'HEAD');
    work('bundle', 'create', file, 'refs/heads/spot-result', '^' + head);
    const goal = { id: 'cell', files: ['other'] };
    const job = { id: 'fc-sim', host: 'worker', head, kind: 'fleet-goal', steps: [goal] } as SpotJob;
    const port = {
      result: () => ({ job, expired: false, result: { seat: 'replacement', receipt: { id: goal.id, head: tip },
        artifact: { sha256: bundleHash(file) } } }),
      download: (_id: string, path: string) => copyFileSync(file, path),
    };
    const harvest = () => harvestGateway(root, job.id, job.host, port);
    expect(harvest).toThrow('Outside assigned paths');
    goal.files = ['input'];
    const output = parseBatchOut(harvest() as string)!;
    const branch = shipBranchOf(output.envelopes[0]!.summary, policy)!;
    const calls: string[][] = [];
    const result = liveShipToHq({ host: job.host, branch, gatewayBatch: job.id, goalId: goal.id,
      title: 'Change', body: 'Sim' }, policy, root, (args, options) => {
      expect(options?.cwd).toBe(root);
      if (args[1] === 'create') expect(gitText(origin, ['rev-parse', 'refs/heads/' + branch])).toBe(tip);
      calls.push(args);
      return { ok: true, stdout: Buffer.from(args[1] === 'list' ? '[]' : 'https://forge.invalid/pull/42'),
        stderr: Buffer.alloc(0), exitCode: 0, maybeTruncated: false };
    });
    expect(calls.map(args => args.slice(0, 2))).toEqual([['pr', 'list'], ['pr', 'create']]);
    expect(result).toMatchObject({ ok: true, created: true, head: tip, pr: 42 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { pullLoop } from '../../../kit/compute-grant/spot-loop.js';

test('worker parks its active lease through checkpoint on interruption and never posts a late result', async () => {
  const calls: string[] = [];
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const ticket = { id: 'batch', lease: 'attempt' };
  const loop = pullLoop('https://relay.invalid', 'seat', async (url, init) => {
    const action = new URL(url).pathname.split('/').pop()!;
    calls.push(action);
    if (action === 'lease') return Response.json({ ...ticket, kind: 'test-shard', head: 'candidate', deadline: Date.now() + 60000 });
    if (action === 'events') return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(Error())));
    expect(JSON.parse(String(init.body))).toEqual({ ...ticket, park: true,
      receipt: { id: ticket.id, kind: 'test-shard', head: 'candidate', partial: true, completed: [0], outcome: 'infra-retry' } });
    return Response.json({ ok: true });
  }, async (_, signal, post, hooks) => {
    hooks!.step!(0);
    ready();
    await new Promise(resolve => signal.addEventListener('abort', resolve));
    await post({ receipt: 'late' });
  });
  await loop.tick(null);
  await started;
  expect(loop.ticket()).toEqual(ticket);
  await loop.tick({ reason: 'interruption' });
  await loop.tick(null);
  expect(calls).toEqual(['lease', 'events', 'checkpoint']);
  loop.close();
});

test('a broken line ends no work: the job goes on and its answer arrives once the relay is back', async () => {
  let broken = false, given = false, wasBroken = false, askedAgain = false;
  const answers: unknown[] = [], ticket = { id: 'batch', lease: 'attempt' };
  const loop = pullLoop('https://relay.invalid', 'seat', async (url, init) => {
    const action = new URL(url).pathname.split('/').pop()!;
    if (broken) { wasBroken = true; throw Error('Connection reset'); }
    askedAgain ||= wasBroken && action === 'events';
    if (action === 'lease') { if (given) return Response.json(null); given = true; return Response.json({ ...ticket, kind: 'test-shard', head: 'candidate', deadline: Date.now() + 60000 }); }
    if (action === 'events') { await Bun.sleep(20); return Response.json(null); }  // wait-reason: the relay holds an empty question
    answers.push(JSON.parse(String(init.body)).receipt);
    return Response.json({ ok: true });
  }, async (_, signal, post) => {
    await Bun.sleep(100); broken = true;  // wait-reason: the job is running when the line breaks
    await Bun.sleep(300); setTimeout(() => { broken = false; }, 500);  // wait-reason: the line stays broken past the job's end
    expect(signal.aborted).toBe(false);
    await post({ receipt: 'whole' });
  });
  await loop.tick(null);
  while (loop.busy()) await Bun.sleep(20);  // wait-reason: the job of this test ends by itself
  expect([answers, askedAgain]).toEqual([['whole'], true]);
  loop.close();
}, 10_000);

import { runSpotHeartbeat } from '../../../kit/compute-grant/spot-cell.js';
import { createSpotHeal } from '../../../kit/compute-grant/spot-heal.js';

// SPOT-SELF-HEAL-LOCAL: a measured healthy host (synthetic disk and runtime), not this test machine's own disk.
const healthyHeal = () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-heal-'));
  return createSpotHeal({ root, home: root, used: () => 0, runtime: () => true });
};

test('authenticated cell begins pulling after its first heartbeat', async () => {
  const base = 'https://relay.invalid', paths: string[] = [];
  await runSpotHeartbeat(base, base + '/v1/spot/nonce', async (url, init) => {
    const path = new URL(url).pathname;
    if (path.startsWith('/latest/')) return Response.json({ instanceId: 'sim' });
    paths.push(path);
    if (path.endsWith('/lease')) expect(new Headers(init.headers).get('authorization')).toBe('Bearer seat');
    return Response.json(path.endsWith('/lease') ? null : { token: 'seat', heartbeatMs: 1,
      expires: path.endsWith('/heartbeat') ? 0 : Date.now() + 60000 });
  }, { heal: healthyHeal() });
  expect(paths).toEqual(['/v1/spot/nonce', '/v1/spot/hello', '/v1/spot/heartbeat', '/v1/spot/lease']);
});

test('a beat that did not arrive is sent again before the next one is due', async () => {
  const base = 'https://relay.invalid', waits: number[] = [];
  let beats = 0;
  await runSpotHeartbeat(base, base + '/v1/spot/nonce', async url => {
    const path = new URL(url).pathname;
    if (path.startsWith('/latest/')) return Response.json({ instanceId: 'sim' });
    if (path.endsWith('/heartbeat') && ++beats === 1) throw Error('Connection reset');
    return Response.json(path.endsWith('/lease') ? null : { token: 'seat', heartbeatMs: 30_000,
      expires: path.endsWith('/heartbeat') ? 0 : Date.now() + 60_000 });
  }, { heal: healthyHeal(), sleep: async ms => { waits.push(ms); } });
  expect(waits.map(ms => ms === 30_000)).toEqual([false, true]);
});

import { runAssignment, type Assignment } from '../../../kit/compute-grant/spot-run.js';

test('worker checks the signed download digest, checks out the assigned ref and returns the actual shard result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-source-'));
  try {
    const git = (...args: string[]) => gitText(root, args);
    const id = 'shard', file = join(root, 'input.bundle');
    git('init');
    writeFileSync(join(root, 'input'), 'measured');
    git('add', 'input');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'fixture');
    const head = git('rev-parse', 'HEAD'), ref = 'refs/spot/' + id + '/' + head;
    git('update-ref', ref, head);
    git('bundle', 'create', file, ref);
    const limits = pullPolicy(loadGrantPolicy().spot!);
    const job: Assignment = { kind: 'test-shard', id, host: 'worker', head, main: head, ref, lease: 'lease',
      heartbeatMs: limits.beat, deadline: Date.now() + limits.ttl, budget: limits.ttl, version: 'sim', policyHash: sha256('sim'),
      steps: [{ argv: ['cat', 'input'] }, { argv: ['false'] }, { argv: ['echo', 'unreachable'] }],
      bundle_url: 'https://storage.invalid/source', sha256: bundleHash(file) };
    const get = async () => new Response(Bun.file(file));
    const results: object[] = [];
    const execute = (assignment: Assignment) => runAssignment(assignment, new AbortController().signal,
      async row => { results.push(row); }, undefined, get);
    await expect(execute({ ...job, sha256: sha256('different') })).rejects.toThrow('Invalid bundle digest');
    await execute(job);
    expect(results).toEqual([{ receipt: { id, head, steps: [
      { rc: 0, stdout: 'measured', stderr: '' }, { rc: 1, stdout: '', stderr: '' },
    ] } }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
