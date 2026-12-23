// Official registry -> relay CLI stdin -> hello/heartbeat -> harmless review receipt.
// Observe: sanitized step outcomes; judge: ledger facts and persisted receipts; recover: reopen, retry, revoke.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/index.js';
import { resetRoomViewMemory } from '../../../resource-ledger/room-view.js';
import { deviceIdentity } from '../../../kit/compute-grant/worker-device.js';
import { workerCapabilities, workerPolicy } from '../../../kit/compute-grant/worker-local.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { spotStatus } from '../../../kit/compute-grant/spot.js';
import { spotJobs, pullPolicy, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { runAssignment, type Assignment } from '../../../kit/compute-grant/spot-run.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const id = 'WIN-MEMBER-ENROLL-PATH';
const base = 'https://relay.invalid';
const wrap = { available: () => true, protect: (b: Uint8Array) => Buffer.concat([Buffer.from('wrapped:'), b]),
  unprotect: (b: Uint8Array) => { assert.equal(Buffer.from(b).subarray(0, 8).toString(), 'wrapped:'); return b.slice(8); } };

async function walk(ctx: SimWorldScenarioContext, readiness: boolean) {
  const root = ctx.universeRoot, relayRoot = join(root, 'relay'), ledger = join(root, 'hq.jsonl');
  const policyFile = join(root, 'facts.json'), dbPath = join(relayRoot, 'compute-grant', 'grants.db');
  mkdirSync(relayRoot, { recursive: true });
  writeFileSync(ledger, ''); writeFileSync(policyFile, '{}');
  const env = { ...process.env, RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: policyFile };
  const saved = [process.env.RESOURCE_FACTS_LEDGER, process.env.RESOURCE_FACTS_POLICY];
  process.env.RESOURCE_FACTS_LEDGER = ledger; process.env.RESOURCE_FACTS_POLICY = policyFile;
  const facts = () => { resetResourceFactsCache(); resetRoomViewMemory(); return resourceFacts(); };
  const cli = async (args: string[], input = '', ledgerPath = ledger) => {
    const result = await simCli(['grant', 'spot', ...args], { mode: 'spawn', stateRoot: relayRoot,
      env: { ...env, RESOURCE_FACTS_LEDGER: ledgerPath }, stdinText: input, detached: false,
      allowPaths: [['grant', 'spot', 'enroll'], ['grant', 'spot', 'revoke']] });
    // Never put raw CLI output (which could contain credentials on a regression) into the scene recorder.
    return { rc: result.exitCode, out: result.stdout, err: result.stderr };
  };
  const write = (host: string, op: 'add' | 'set' | 'rm', health?: string) => {
    const result = writeHost({ op, host, by: 'GUARDIAN', reason: id, kind: 'host',
      ...(op === 'add' ? { addTags: [...workerPolicy().enrollment_tags, 'role:win-test', 'role:review'] } : {}),
      ...(health ? { health } : {}) }, { ledgerPath: ledger });
    assert.ok(['applied', 'noop'].includes(result.result), result.why);
  };
  const devices = [0, 1].map(n => ({ host: `sim-${ctx.seed}-${n}`, identity: deviceIdentity(join(root, String(n)), wrap) }));
  let store = new GrantStore(dbPath), at = Date.now(), upstream = 0;
  const p = loadGrantPolicy(), spot = p.spot!;
  const relay = () => makeGrantRelay({ store, policy: () => p, now: () => at, adapters: {}, keyFor: async () => null,
    peer: () => null, record: () => {}, spot: { url: () => `https://100.64.0.${ctx.seed + 1}`, token: async () => 'synthetic-upstream', send: async () => {
      upstream++;
      return new Response(JSON.stringify({ event: { type: 'text', delta: 'Reviewed' } }) + '\n' + JSON.stringify({ done: true }),
        { headers: { 'content-type': 'application/x-ndjson' } });
    } } });
  let server = relay();
  const call = (action: string, body?: object, token?: string) => server.handle(new Request(base + '/v1/spot/' + action,
    { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body && JSON.stringify(body) }));
  const connect = async (d: typeof devices[number]) => {
    const { nonce } = await (await call('nonce', {})).json() as { nonce: string };
    const response = await call('hello', d.identity.hello(d.host, nonce));
    assert.equal(response.status, 200, 'enrolled device hello');
    const seat = await response.json() as { token: string; documentHash: string };
    assert.equal((await call('heartbeat', { instanceId: d.host, documentHash: seat.documentHash,
      capabilities: workerCapabilities('win32', () => null) }, seat.token)).status, 200);
    return seat;
  };
  try {
    const first = devices[0]!;
    const absent = await cli(['enroll', first.host], first.identity.publicKey);
    assert.notEqual(absent.rc, 0, 'missing host refused');
    assert.ok(absent.err.includes('host absent from relay resource facts'), 'missing host explains the relay registry boundary');
    const proposed = writeHost({ op: 'add', host: first.host, by: 'OP', reason: id }, { ledgerPath: ledger });
    assert.equal(proposed.result, 'proposed');
    assert.equal(facts().hosts.some(h => h.host === first.host), false);
    devices.forEach(d => write(d.host, 'add'));
    const selected = facts().hosts.filter(h => h.tags?.includes('role:win-test'));
    assert.equal(selected.length, devices.length);
    assert.ok(selected.every(h => h.source === 'ledger' && h.registryHealth === 'onboarding'));
    // A different relay ledger is a real disconnection, never replaced with handmade facts.
    const other = join(root, 'other.jsonl'); writeFileSync(other, '');
    assert.notEqual((await cli(['enroll', first.host], first.identity.publicKey, other)).rc, 0);
    const members = selected.map(h => devices.find(d => d.host === h.host)!);
    if (!readiness) members.forEach(d => write(d.host, 'set', 'ready'));
    // Concurrent official commands must commit exactly one intent, even when the caller loses the response.
    ctx.recorder.event('enroll.intent', { members: devices.length });
    const concurrent = await Promise.all([cli(['enroll', first.host], first.identity.publicKey), cli(['enroll', first.host], first.identity.publicKey)]);
    assert.equal(concurrent.filter(r => r.rc === 0).length, 1);
    assert.ok(concurrent.some(r => /already enrolled/.test(r.err)), 'duplicate enrollment has an actionable refusal');
    assert.equal((await cli(['enroll', devices[1]!.host], devices[1]!.identity.publicKey)).rc, 0, 'second CLI stdin enrollment');
    assert.notEqual((await cli(['enroll', first.host], devices[1]!.identity.publicKey)).rc, 0, 'new key cannot replace enrolled key');
    store.close(); store = new GrantStore(dbPath); server = relay();
    assert.equal(store.db.query<{ n: number }, []>('SELECT count(*) n FROM expected_cells').get()!.n, devices.length);
    ctx.recorder.event('enroll.outcome', { members: devices.length, duplicateRefused: true, changedKeyRefused: true });
    const seats: Awaited<ReturnType<typeof connect>>[] = [];
    for (const d of members) seats.push(await connect(d));
    const queue = () => spotJobs(store.db, pullPolicy(spot), () => at);
    for (const [index, d] of members.entries()) {
      const job: SpotJob = { id: `review-${ctx.seed}-${index}`, kind: 'review', host: d.host, ref: 'main', head: 'a'.repeat(40),
        budget: spot.ttl, deadline: at + spot.lease, bundle_url: '', sha256: 'b'.repeat(64), policyHash: 'c'.repeat(64),
        version: 'sim', steps: [{ backend: 'sim', prompt: 'Return the synthetic review receipt' }] };
      ctx.recorder.event('job.intent', { index });
      queue().admin('enqueue', job); queue().admin('enqueue', job);
      store.close(); store = new GrantStore(dbPath); server = relay();
      const leaseResponse = await call('lease', undefined, seats[index]!.token);
      assert.equal(leaseResponse.status, 200);
      const assignment = await leaseResponse.json() as Assignment;
      assert.equal(assignment?.id, job.id, 'real relay leases the selected ledger member job');
      await runAssignment(assignment, new AbortController().signal, async result => {
        assert.equal((await call('result', { id: assignment.id, lease: assignment.lease, ...result }, seats[index]!.token)).status, 200);
      }, { base, save: async () => {} }, (url, init) => server.handle(new Request(url, init)));
      store.close(); store = new GrantStore(dbPath); server = relay();
      queue().admin('enqueue', job);
      const receipt = queue().admin('result', { id: job.id }) as { result: { receipt: { steps: { rc: number; stdout: string }[] } } };
      assert.equal(receipt.result.receipt.steps[0]!.rc, 0);
      assert.equal(receipt.result.receipt.steps[0]!.stdout, 'Reviewed');
      ctx.recorder.event('job.outcome', { index, receipt: true });
    }
    assert.equal(upstream, devices.length);
    assert.equal(store.db.query<{ n: number }, []>('SELECT count(*) n FROM spot_jobs WHERE result IS NOT NULL').get()!.n, devices.length);
    if (readiness) {
      const health = facts().hosts.find(h => h.host === first.host)!.registryHealth;
      const ready = spotStatus(store.db, spot, first.host, at).ready;
      ctx.recorder.event('readiness.finding', { registryHealth: health, senderReady: ready, receipts: devices.length });
      if (health !== 'ready' && ready) return { ok: false as const, reason: 'onboarding-sender-ready',
        diff: 'needs: src/kit/compute-grant/spot.ts and relay.ts reconcile registry readiness with sender status and job admission; onboarding members returned receipts' };
    }
    at += Math.max(spot.lease, spot.ttl) + 1;
    assert.equal((await call('heartbeat', { instanceId: first.host, documentHash: seats[members.findIndex(d => d.host === first.host)]!.documentHash }, seats[members.findIndex(d => d.host === first.host)]!.token)).status, 401);
    await connect(first); // Fresh hello renews an enrolled device after an offline lease; no administrator.
    // Unreadable is not an empty healthy registry: inspect the whole read plus CLI denial for the other device.
    appendFileSync(other, '{"event":"world-actor"}\n');
    const broken = resourceFacts({ ledgerPath: other, fresh: true });
    assert.equal(broken.registryRead, false); assert.ok(broken.warnings.length);
    assert.notEqual((await cli(['enroll', first.host], first.identity.publicKey, other)).rc, 0);
    write(first.host, 'rm');
    assert.equal(facts().hosts.some(h => h.host === first.host), false);
    // Registry retirement alone does not delete the relay authorization: the explicit local revoke is necessary.
    await connect(first);
    assert.equal((await cli(['revoke', first.host])).rc, 0);
    const { nonce } = await (await call('nonce', {})).json() as { nonce: string };
    assert.equal((await call('hello', first.identity.hello(first.host, nonce))).status, 401);
    assert.notEqual((await cli(['enroll', first.host], first.identity.publicKey)).rc, 0);
    ctx.recorder.event('path.proved', { members: devices.length, receipts: devices.length, expiredReconnect: true,
      isolatedLedgerRefused: true, unreadableReported: true, removalRequiresRelayRevoke: true });
    return { ok: true as const };
  } finally {
    store.close();
    [ 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY' ].forEach((key, i) => {
      if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i];
    });
    resetResourceFactsCache(); resetRoomViewMemory();
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [false, true].map(readiness => ({
  id: id + (readiness ? '-READINESS' : ''), title: 'Two ledger Windows members through official enrollment' + (readiness ? ': readiness finding' : ''),
  async run(ctx) { try { return await walk(ctx, readiness); } catch (error) {
    return { ok: false, diff: error instanceof Error ? error.message : 'Enrollment path failed' };
  } },
}));
