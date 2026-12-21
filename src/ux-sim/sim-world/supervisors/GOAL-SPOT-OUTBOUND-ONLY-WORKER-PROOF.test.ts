// C1: compose the existing real entry-point proofs; no expected-value reimplementation.
import './GOAL-SPOT-GW-IDENTITY-TRANSPORT-PROOF.test.js';
import './GOAL-SPOT-GW-PULL-ENVELOPE-PROOF.test.js';
import './GOAL-SPOT-GW-BRAIN-GITHUB-NOSECRET-PROOF.test.js';
import './spot-gateway.test.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { tailnet, removeTailnetHost, sweepRetiredSpotDevices, type Device } from '../../../res-graphs/tailnet.js';
import { emptyFleet, loadFleet, loadSpotPolicy, nodeRetire, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { expectSpot, revokeSpot } from '../../../kit/compute-grant/spot.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';

function network(initial: Device[]) {
  let devices = [...initial], refuse = false;
  const deleted: string[] = [];
  const net = tailnet('synthetic', (async (input, init) => {
    const id = new URL(String(input)).pathname.split('/').pop()!;
    if (init?.method === 'DELETE') {
      if (refuse) return new Response(null, { status: 503 });
      deleted.push(id);
      devices = devices.filter(d => d.id !== id);
      return new Response(null, { status: 200 });
    }
    return Response.json({ devices });
  }) as typeof fetch);
  return { net, deleted, refuse: (v: boolean) => { refuse = v; } };
}
const device = (host: string): Device => ({ id: host, hostname: host, name: host + '.sim.invalid', addresses: [],
  connectedToControl: false, tags: [loadSpotPolicy().providers.tailnetTag] });
function worker(host: string): SpotWorker {
  const offer = loadSpotPolicy().offers.find(o => o.market === 'spot')!;
  const at = new Date().toISOString();
  return { ...offer, offerId: offer.id, host, state: 'failed', instanceId: 'i-12345678', publicIp: null,
    tailnetIp: null, hourlyUsd: 0, launchedAt: at, stateAt: at };
}

test('C2: nodeRetire deletes offline devices, holds API failure and retries without guest access', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-retire-'));
  try {
    const host = 'synthetic-retired', n = network([device(host)]);
    n.refuse(true);
    const d = { root, now: new Date(), policy: loadSpotPolicy(), meter() {}, facts: { retire() {} },
      spot(step: string) { expect(step).toBe('terminate'); return { status: 0, stdout: '{}', stderr: '' }; },
      removeTailnet: async (h: string) => removeTailnetHost(await n.net, h),
    } as unknown as SpotDeps;
    saveFleet(d, { ...emptyFleet(), workers: [worker(host)] });
    expect(await nodeRetire(d, host)).toMatchObject({ outcome: 'fail', failed: [host], done: [] });
    expect(loadFleet(root).workers[0]).toMatchObject({ tailnetDeletePending: true, state: 'draining', endedAt: d.now.toISOString() });
    expect(readFileSync(join(root, 'spot-workers/events.jsonl'), 'utf8')).toContain('tailnet-device-delete');
    n.refuse(false);
    expect(await nodeRetire(d)).toMatchObject({ outcome: 'ok', done: [host] });
    expect(n.deleted).toEqual([host]);
    expect(loadFleet(root).workers[0]?.tailnetDeletePending).toBeUndefined();
    await removeTailnetHost(await n.net, host); // retry after a lost success reply
    const gateway = { ...worker('synthetic-gateway'), transport: 'gateway' as const };
    saveFleet(d, { ...emptyFleet(), workers: [gateway] });
    expect(await nodeRetire(d, gateway.host)).toMatchObject({ outcome: 'ok' });
    expect(n.deleted).toEqual([host]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C2: cleanup excludes untagged, fixed, online, active and ambiguous devices', async () => {
  const hosts = ['retired', 'untagged', 'fixed', 'online', 'active'];
  const devices = hosts.map(device);
  devices[1]!.tags = [];
  devices[3]!.connectedToControl = true;
  const workers: SpotWorker[] = hosts.map(h => ({ ...worker(h), state: 'retired' as const, endedAt: new Date().toISOString() }));
  workers[2]!.fixed = true;
  workers[4]!.state = 'ready';
  const n = network(devices), net = await n.net, tag = loadSpotPolicy().providers.tailnetTag;
  expect(await sweepRetiredSpotDevices(net, workers, tag)).toEqual({ apply: false, hosts: ['retired'] });
  expect(n.deleted).toEqual([]);
  expect(await sweepRetiredSpotDevices(net, workers, tag, true)).toEqual({ apply: true, hosts: ['retired'] });
  expect(n.deleted).toEqual(['retired']);
  const duplicate = network([device('duplicate'), { ...device('duplicate'), id: 'other' }]);
  await expect(removeTailnetHost(await duplicate.net, 'duplicate')).rejects.toThrow('Ambiguous');
  expect(duplicate.deleted).toEqual([]);
});

test('C1: targeted retirement and batch kill revoke authorization at the real relay entry', async () => {
  const store = new GrantStore(':memory:'), policy = loadGrantPolicy(), p = policy.spot!;
  try {
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null,
      peer: () => 'sim', record() {} });
    const tokens = ['1', '2'].map(n => {
      const instanceId = 'i-' + n.repeat(8), token = 'est_' + sha256(instanceId);
      expectSpot(store.db, p, { instanceId, pool: 'sim', region: Object.keys(p.certificates)[0]!,
        accountId: '1'.repeat(12), roles: ['test'] });
      store.db.run('UPDATE expected_cells SET token_sha256=?,expires=lease,document=? WHERE instance=?',
        [sha256(token), sha256(instanceId), instanceId]);
      return { instanceId, token };
    });
    const beat = (n: number) => relay.handle(new Request('https://relay.invalid/v1/spot/heartbeat', {
      method: 'POST', headers: { authorization: 'Bearer ' + tokens[n]!.token },
      body: JSON.stringify({ instanceId: tokens[n]!.instanceId, documentHash: sha256(tokens[n]!.instanceId) }),
    }));
    expect((await beat(0)).ok).toBe(true);
    expect(revokeSpot(store.db, tokens[0]!.instanceId)).toBe(1);
    expect((await beat(0)).status).toBe(401);
    expect((await beat(1)).ok).toBe(true);
    expect(revokeSpot(store.db)).toBe(1);
    expect((await beat(1)).status).toBe(401);
  } finally { store.close(); }
});

test('C1: actual gateway terminate revokes before cloud deletion and never contacts the worker', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-revoke-'));
  try {
    const fake = (name: string, body: string) => writeFileSync(join(root, name), '#!/bin/bash\n' + body, { mode: 0o700 });
    fake('ssh', `[[ "$*" == *" relay-admin "* && "$*" == *"grant spot revoke i-12345678"* ]] || exit 2
      echo revoke >> "$HOME/order"
      [[ ! -e "$HOME/refuse" ]]`);
    fake('tailscale', 'exit 99');
    fake('aws', `case "$2" in
      describe-instances) echo i-12345678 ;;
      terminate-instances) echo terminate >> "$HOME/order" ;;
      wait) : ;;
      *) exit 2;; esac`);
    const args = { provider: 'aws', region: 'synthetic', transport: 'gateway', instanceId: 'i-12345678',
      gateway: { admin: 'relay-admin' } };
    const run = () => spawnSync('bash', ['scripts/res/spot-actuator.sh', 'terminate', 'spot-synthetic', JSON.stringify(args)],
      { env: { ...process.env, HOME: root, ELANOUS_CLOUD_CLI_DIR: root }, encoding: 'utf8' });
    const first = run();
    expect(first.status, first.stderr).toBe(0);
    expect(readFileSync(join(root, 'order'), 'utf8').trim().split('\n')).toEqual(['revoke', 'terminate']);
    writeFileSync(join(root, 'refuse'), '');
    expect(run().status).toBe(1);
    expect(readFileSync(join(root, 'order'), 'utf8').trim().split('\n')).toEqual(['revoke', 'terminate', 'revoke']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
