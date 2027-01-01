import { createSpotHeal } from '../../../kit/compute-grant/spot-heal.js';
import { runSpotHeartbeat } from '../../../kit/compute-grant/spot-cell.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, loadFleet, loadSpotPolicy, nodeLaunch, nodeJoin, nodeOnboard, nodeWatch, offerArg,
  saveFleet, transportArgs, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';

test('gateway launch uses no tailnet or worker SSH, heartbeat owns readiness and loss', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  try {
    const policy = loadSpotPolicy(), offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const now = new Date(), host = 'spot-sim-worker';
    const worker: SpotWorker = { ...offer, offerId: offer.id, host, state: 'joining', transport: 'gateway', roles: ['test'],
      hourlyUsd: 0, launchedAt: now.toISOString(), stateAt: now.toISOString(), instanceId: 'i-12345678', publicIp: null, tailnetIp: null };
    const prefixes = { relay: 'pl-a', github: 'pl-b', npm: 'pl-c', bun: 'pl-d', gcs: 'pl-e' };
    Object.assign(policy.gateway!, { prefixes, admin: 'relay-admin', group: 'sg-abcdef', family: 'sim-clean' });
    const args = { ...offerArg(offer, policy), ...transportArgs(policy, worker) };
    const fake = (name: string, body: string) => writeFileSync(join(root, name), '#!/bin/bash\nset -eu\n' + body + '\n', { mode: 0o700 });
    const group = { IpPermissions: [], IpPermissionsEgress: [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443,
      IpRanges: [], Ipv6Ranges: [], UserIdGroupPairs: [], PrefixListIds: Object.values(prefixes).map(PrefixListId => ({ PrefixListId })) }] };
    fake('aws', `case "$2" in
      get-caller-identity) echo 111111111111 ;;
      describe-security-groups) cat "$HOME/group" ;;
      describe-images) echo ami-1234 ;;
      get-managed-prefix-list-entries) echo '{"Entries":[{"Cidr":"192.0.2.0/24"},{"Cidr":"198.51.100.0/23"}]}' ;;
      run-instances) echo "$*" > "$HOME/request"; while [[ $1 != --user-data ]]; do shift; done
        cp "\${2#file://}" "$HOME/boot"; echo i-12345678 ;;
      wait|describe-instances) : ;;
      *) exit 2;; esac`);
    fake('ssh', `echo "$*" >> "$HOME/ssh.log"
      [[ "$*" == *" relay-admin "* ]] || exit 1
      if [[ "$*" == *" spot expect" ]]; then cat > "$HOME/expected"; fi`);
    fake('tailscale', 'touch "$HOME/tailnet"; exit 1');
    const launch = (ingress: object[]) => {
      writeFileSync(join(root, 'group'), JSON.stringify({ SecurityGroups: [{ ...group, IpPermissions: ingress }] }));
      return spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', host, JSON.stringify(args)],
        { env: { ...process.env, HOME: root, ELANOUS_CLOUD_CLI_DIR: root }, encoding: 'utf8' });
    };
    expect(launch([{}]).status).toBe(2);
    const r = launch([]);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const read = (file: string) => readFileSync(join(root, file), 'utf8');
    expect(read('boot')).not.toMatch(/tailscale|authorized_keys|presign|est_|auth-key/);
    expect(read('boot')).toContain('grant spot-cell');
    expect(read('boot').indexOf('prewarm.sh')).toBeLessThan(read('boot').indexOf('--unit=spot-cell'));
    expect(read('request')).toContain('HttpPutResponseHopLimit=1');
    expect(read('request')).not.toContain('--key-name');
    expect(JSON.parse(read('expected')).instanceId).toBe(worker.instanceId);
    expect(read('ssh.log')).not.toContain(host);
    expect(() => read('tailnet')).toThrow();
    // SPOT-PULL-FILES-S3: with the S3 store the group and the machine's own firewall open that store and no longer the other one.
    const s3 = { ...prefixes, s3: 'pl-f' };
    args.gateway = { ...(args.gateway as object), store: 's3', prefixes: s3 };
    expect(launch([]).stderr).toContain('unsafe gateway security group');
    group.IpPermissionsEgress[0]!.PrefixListIds = Object.entries(s3).filter(([k]) => k !== 'gcs').map(([, PrefixListId]) => ({ PrefixListId }));
    const viaS3 = launch([]);
    expect([viaS3.status, viaS3.stderr]).toEqual([0, '']);
    expect(read('boot')).toContain("store='192.0.2.0/24, 198.51.100.0/23'");
    expect(read('boot')).not.toContain('storage.googleapis.com');
    let ready = true;
    const calls: string[] = [];
    const d = { root, now, policy, facts: {}, spot(step: string, _: string, arg: any) {
      calls.push(step);
      if (arg.transport !== 'gateway') throw Error('transport lost');
      return { status: 0, stdout: JSON.stringify({ ready, heartbeat: +now, state: 'running' }), stderr: '' };
    } } as unknown as SpotDeps;
    saveFleet(d, { ...emptyFleet(), workers: [worker] });
    expect((await nodeJoin(d, host)).outcome).toBe('ok');
    expect((await nodeOnboard(d, host)).outcome).toBe('ok');
    expect(loadFleet(root).workers[0]).toMatchObject({ state: 'ready', tailnetIp: null });
    ready = false;
    // The machine of a worker that fell is not waited for: its work is handed back in the round that sees it.
    const handed: string[] = [];
    Object.assign(d, { stateRoot: join(root, 'state'), drainJobs: async (_: string, h: string) => { handed.push(h); return true; } });
    await nodeWatch(d);
    expect(handed).toEqual([host]);
    expect(loadFleet(root).workers[0]?.state).toBe('failed');
    expect(calls).toEqual(['join', 'heartbeat', 'list', 'notice', 'cloud']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15000);

test('worker uses IMDSv2, keeps bearer private and stops on revocation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gw-heartbeat-'));
  const base = 'https://relay.invalid', seen: string[] = [];
  try {
  await expect(runSpotHeartbeat(base, base + '/v1/spot/nonce', async (url, init) => {
    const path = new URL(url).pathname;
    seen.push(path);
    const headers = new Headers(init.headers);
    if (path.endsWith('/token')) {
      expect(init.method).toBe('PUT');
      return new Response('session');
    }
    if (path.startsWith('/latest/')) {
      expect(headers.get('X-aws-ec2-metadata-token')).toBe('session');
      return new Response(path.endsWith('/document') ? '{"instanceId":"i-12345678"}' : 'signature');
    }
    expect(init.redirect).toBe('error');
    if (path.endsWith('/nonce')) return Response.json({ nonce: 'challenge' });
    if (path.endsWith('/hello')) {
      expect(JSON.parse(String(init.body))).toMatchObject({ nonce: 'challenge', pkcs7: 'signature' });
      return Response.json({ token: 'seat', expires: Date.now() + 60000 });
    }
    expect(headers.get('authorization')).toBe('Bearer seat');
    expect(String(init.body)).not.toContain('seat');
    return new Response(null, { status: 401 });
  }, { heal: createSpotHeal({ root, home: root, used: () => 1, runtime: () => true }), notice: () => undefined })).rejects.toThrow('Spot authorization refused');
  expect(seen.slice(-3)).toEqual(['/v1/spot/nonce', '/v1/spot/hello', '/v1/spot/heartbeat']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('launch persists per-host selection across a policy change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  try {
    const policy = loadSpotPolicy(), now = new Date(), host = 'spot-sim-launch';
    const offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    policy.gateway!.hosts[host] = 'gateway';
    mkdirSync(join(root, 'spot-workers'));
    writeFileSync(join(root, 'spot-workers/facts.json'), JSON.stringify({ at: now.toISOString(), monthSpendUsd: 0,
      spotMonthUsd: 0, leases: [], load: {}, autoscale: null }));
    const d = { root, policy, now, newHost: () => host, newWorkHold: () => null, meter: () => {}, ratesTsv: () => '',
      spot(step: string, _: string, args: any) {
        if (step === 'launch' || step === 'join') expect(args.transport).toBe('gateway');
        return { status: 0, stdout: JSON.stringify({ usd: 0.01, score: 9, pool: 'spot', available: 100, units: 8, instanceId: 'i-12345678', ready: true, heartbeat: +now }), stderr: '' };
      } } as unknown as SpotDeps;
    expect((await nodeLaunch(d, offer)).outcome).toBe('ok');
    policy.gateway!.hosts[host] = 'tailnet';
    expect((await nodeJoin(d, host)).outcome).toBe('ok');
    expect(loadFleet(root).workers[0]).toMatchObject({ transport: 'gateway', tailnetIp: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
