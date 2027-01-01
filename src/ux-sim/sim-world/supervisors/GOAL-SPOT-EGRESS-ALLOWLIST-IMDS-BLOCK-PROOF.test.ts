import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { expectSpot, spotSeat } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import relayMap from './spot-derpmap.recorded.json';
import { loadSpotPolicy, nodeLaunch, offerArg, type SpotDeps } from '../../../res-graphs/spot-workers.js';

test('GUARDIAN launches isolated AWS demand with no tailnet and refuses widened SG or extra class seats', async () => {
  const root = mkdtempSync(join(tmpdir(), 'egress-'));
  try {
    const policy = loadSpotPolicy(), now = new Date('2026-12-23T00:00:00Z');
    const aws = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const gateway = policy.gateway!;
    Object.assign(gateway, { admin: 'sim', isolated_group: 'sg-ab', family: 'clean', prefixes: { relay: 'pl-a', gcs: 'pl-b' } });
    const file = (name: string) => join(root, name);
    const read = (name: string) => readFileSync(file(name), 'utf8');
    const fake = (name: string, body: string) => writeFileSync(file(name), '#!/bin/bash\nset -eu\n' + body, { mode: 0o700 });
    fake('ssh', 'if [[ "$*" == *" spot expect" ]]; then cat > "$HOME/seat"; fi');
    fake('eln', 'echo "export $4=\x27fixture\x27"');
    fake('aws', `case "$2" in
      cp) cat >/dev/null ;;
      presign) echo fixture ;;
      get-caller-identity) echo 111111111111 ;;
      describe-security-groups) cat "$HOME/group" ;;
      describe-images) echo ami-test ;;
      run-instances) echo "$*" > "$HOME/request"
        for a in "$@"; do case "$a" in file://*) cp "\${a#file://}" "$HOME/boot";; esac; done
        echo i-12345678 ;;
      wait|describe-instances) : ;;
      *) exit 2;; esac`);
    const launch = (arg: object) => spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'spot-sim-cell', JSON.stringify(arg)],
      { env: { ...process.env, HOME: root, TMPDIR: root, ELANOUS_CLOUD_CLI_DIR: root }, encoding: 'utf8' });
    fake('curl', `cat '${join(import.meta.dir, 'spot-derpmap.recorded.json')}'`);
    writeFileSync(file('key'), 'test'); writeFileSync(file('key.pub'), 'test');
    expect(launch({ ...offerArg(aws, policy), sshKey: file('key'), meshPeers: [] }).status).toBe(0);
    expect(read('request')).toContain('HttpPutResponseHopLimit=1');
    const boot = read('boot');
    for (const hosts of ['github', 'packages']) {
      for (const name of gateway.egress[hosts] as string[]) expect(boot).toContain(name);
    }
    // Package mirrors are closed once the firewall is up: what the worker setup needs from them is installed before it.
    const beforeFirewall = boot.slice(0, boot.indexOf('/usr/local/sbin/spot-egress'));
    expect(beforeFirewall).toMatch(/apt-get .*install -y --allow-downgrades -qq \$PK /);
    const install = beforeFirewall.match(/^PK=(.*)$/m)![1]!.replaceAll('\\ ', ' ').split(' ');
    for (const packageSpec of [
      'build-essential=12.10ubuntu1',
      'python3=3.12.3-0ubuntu2.1',
      'git=1:2.43.0-1ubuntu7.5',
      'curl=8.5.0-2ubuntu10.17',
      'openssh-client=1:9.6p1-3ubuntu13.20',
      'gh=2.45.0-1ubuntu0.3',
      'bubblewrap=0.9.0-1ubuntu0.3',
    ]) expect(install).toContain(packageSpec);
    // The firewall must admit the relay servers that exist: the names come from the published map, only of the policy regions.
    const allowed = (text: string) => /^names='(.*)'$/m.exec(text)![1]!.split(' ');
    const relayNames = (regions: string[]) => Object.values(relayMap.Regions).filter(r => regions.includes(r.RegionCode)).flatMap(r => r.Nodes.map(n => n.HostName)).sort();
    const inRegions = relayNames(gateway.egress.derp_regions as string[]);
    const relaysOf = (text: string) => allowed(text).filter(n => /^derp\d/.test(n)).sort();
    expect(inRegions).not.toEqual([]);
    expect(relaysOf(boot)).toEqual(inRegions);
    expect(allowed(boot)).toContain('controlplane.tailscale.com');
    // Map unreadable, or answering something else: the listed names, said so in the launch result. A retired name in the list fails here.
    for (const body of ['exit 22', 'echo "<html>"', `echo '{"Regions":{"1":{"RegionCode":"tok","Nodes":[{"HostName":"*.example.com"}]}}}'`]) {
      fake('curl', body);
      const listed = launch({ ...offerArg(aws, policy), sshKey: file('key'), meshPeers: [] });
      expect(JSON.parse(listed.stdout).relays).toBe('list');
      expect(relaysOf(read('boot'))).toEqual(inRegions);
    }
    expect(boot.indexOf('systemctl enable --now spot-egress')).toBeLessThan(boot.indexOf('tailscale up'));
    // Exercise the actual generated guest program with synthetic DNS and a recording kernel boundary.
    fake('getent', 'if [[ $1 == group ]]; then echo s:x:123:; else printf "10.1.2.3 STREAM\\n1.2.3.4 STREAM\\n"; fi');
    fake('nft', 'cat > "$HOME/rules"');
    const refresh = () => spawnSync('bash', [], { input: boot.split("<<'FIREWALL'\n")[1]!.split('\nFIREWALL')[0]!.replace('/run/spot-egress.seen', file('seen')),
      env: { ...process.env, PATH: root + ':' + process.env.PATH, HOME: root } });
    expect(refresh().status).toBe(0);
    const rules = read('rules');
    expect(rules).toContain('hook output priority filter; policy drop');
    expect(rules).toContain('hook forward priority filter; policy drop');
    expect(rules).toContain('meta skgid 123 ip daddr 169.254.169.254');
    expect(rules).toMatch(/ip daddr \{ 0\.0\.0\.0\/8, 10\.0\.0\.0\/8, 100\.64\.0\.0\/10, 127\.0\.0\.0\/8, 169\.254\.0\.0\/16, 172\.16\.0\.0\/12, 192\.168\.0\.0\/16, 198\.18\.0\.0\/15, 224\.0\.0\.0\/3 \} counter drop/);
    expect(rules).toContain('ip daddr { 1.2.3.4,10.1.2.3 } tcp dport 443 accept');
    expect(rules.indexOf('224.0.0.0/3 } counter drop')).toBeLessThan(rules.indexOf('ip daddr { 1.2.3.4,10.1.2.3 } tcp dport 443 accept'));
    // SPOT-EGRESS-KEEPS-LIVE-ADDRESSES: DNS answers with another part of the same pool. The address a live connection uses stays open,
    // a failed lookup closes nothing, and an address no answer has named for an hour is closed.
    const open = () => /ip daddr \{ ([0-9.,]+) \} tcp dport 443 accept/.exec(read('rules'))![1]!.split(',').sort();
    fake('getent', 'if [[ $1 == group ]]; then echo s:x:123:; else printf "5.6.7.8 STREAM\\n"; fi');
    expect(refresh().status).toBe(0);
    expect(open()).toEqual(['1.2.3.4', '10.1.2.3', '5.6.7.8']);
    fake('getent', 'if [[ $1 == group ]]; then echo s:x:123:; else exit 2; fi');
    expect(refresh().status).toBe(0);
    expect(open()).toEqual(['1.2.3.4', '10.1.2.3', '5.6.7.8']);
    writeFileSync(file('seen'), read('seen').replace(/^1\.2\.3\.4 .*$/m, '1.2.3.4 1'));
    expect(refresh().status).toBe(0);
    expect(open()).toEqual(['10.1.2.3', '5.6.7.8']);
    // Only allowed names are ever looked up, and everything the list does not hold still meets the final drop.
    fake('getent', 'if [[ $1 == group ]]; then echo s:x:123:; else shift; echo "$*" > "$HOME/asked"; case "$1" in *evil*) echo "9.9.9.9 STREAM";; *) echo "5.6.7.8 STREAM";; esac; fi');
    expect(refresh().status).toBe(0);
    expect(read('asked').trim().split(' ')).toEqual(allowed(boot));
    expect(open()).not.toContain('9.9.9.9');
    expect(read('rules')).toMatch(/tcp dport 443 accept\s+counter drop\s+\}/);
    mkdirSync(file('spot-workers'));
    writeFileSync(file('spot-workers/facts.json'), JSON.stringify({ at: now.toISOString(), monthSpendUsd: 0,
      spotMonthUsd: 0, leases: [], load: {}, autoscale: null }));
    let arg: Record<string, unknown> = {};
    const d = { root, policy, now, replacementStage: 'high-risk', newHost: () => 'spot-sim-cell',
      newWorkHold: () => null, meter: () => {}, ratesTsv: () => '', spot(step: string, _: string, args: typeof arg) {
        if (step === 'launch') arg = args;
        return { status: 0, stdout: JSON.stringify({ usd: 0.01, score: 9, instanceId: 'i-12345678', pool: 'aws-spot', available: 64, units: 4 }), stderr: '' };
      } } as unknown as SpotDeps;
    expect(await nodeLaunch(d, aws)).toMatchObject({ outcome: 'ok' });
    expect(arg.transport).toBe('gateway');
    expect((await nodeLaunch(d, aws)).outcome).toBe('none');
    for (const extra of [true, false]) {
      const ids = extra ? ['pl-a', 'pl-b', 'pl-c'] : ['pl-a', 'pl-b'];
      writeFileSync(file('group'), JSON.stringify({ SecurityGroups: [{ IpPermissions: [], IpPermissionsEgress: [
        { IpProtocol: 'tcp', FromPort: 443, ToPort: 443, IpRanges: [], Ipv6Ranges: [], UserIdGroupPairs: [],
          PrefixListIds: ids.map(PrefixListId => ({ PrefixListId })) }] }] }));
      const r = launch(arg);
      expect([r.status, extra || r.stderr]).toEqual(extra ? [2, true] : [0, '']);
    }
    expect(read('request')).toContain('--security-group-ids sg-ab');
    expect(read('boot')).not.toMatch(/tailscale|authorized_keys|presign|github|registry\.npm/);
    expect(read('boot')).toContain('NoNewPrivileges=yes');
    expect(JSON.parse(read('seat'))).toMatchObject({ pool: 'high-risk', instanceId: 'i-12345678' });
    expect(spawnSync('bash', ['-n', file('boot')]).status).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15000);

test('registered pool binds first lease and retry, and class traffic takes priority', () => {
  const store = new GrantStore(':memory:');
  try {
    let now = Date.parse('2026-12-23T00:00:00Z');
    const p = loadGrantPolicy().spot!, limits = pullPolicy(p), jobs = spotJobs(store.db, limits, () => now);
    function owner(n: number, pool: string) {
      const instanceId = 'i-' + String(n).repeat(8), token = 'est_' + sha256(instanceId);
      expectSpot(store.db, p, { instanceId, pool, region: Object.keys(p.certificates)[0]!,
        accountId: '1'.repeat(12), roles: ['test-shard'] }, now);
      store.db.run('UPDATE expected_cells SET token_sha256=?,expires=? WHERE instance=?', [sha256(token), now + p.ttl, instanceId]);
      const seat = spotSeat(store.db, new Request('https://sim.invalid', { headers: { authorization: 'Bearer ' + token } }), p, now)!;
      return { ...seat, seat: instanceId, host: instanceId };
    }
    const ordinary = owner(1, 'shared'), a = owner(2, 'high-risk'), b = owner(3, 'high-risk');
    const job: SpotJob = { id: 'ordinary', kind: 'test-shard', host: a.host, ref: 'main', head: 'b'.repeat(40),
      policyHash: sha256('p'), sha256: sha256('b'), version: 'sim', steps: [{}], deadline: now + p.ttl,
      budget: p.ttl, bundle_url: 'https://sim.invalid/job' };
    jobs.admin('enqueue', job);
    expect(jobs.lease(a, a.roles)).toBeNull();
    for (const risk of ['external-pr', 'customer-code', 'untrusted-goal'] as const)
      jobs.admin('enqueue', { ...job, id: risk, risk, host: ordinary.host });
    expect(jobs.admin('demand', { id: '' })).toEqual({ workers: 3 });
    expect(jobs.lease(ordinary, ordinary.roles)).toBeNull();
    expect(jobs.lease(a, a.roles)?.id).toBe('external-pr');
    expect(jobs.lease(b, b.roles)).toBeNull();
    now += limits.ttl;
    expect(jobs.lease(ordinary, ordinary.roles)).toBeNull();
    expect(jobs.lease(b, b.roles)?.id).toBe('external-pr');
    now += limits.ttl;
    expect(jobs.lease(a, a.roles)).toBeNull(); // a spent seat cannot receive customer code
    expect(jobs.lease(b, b.roles)).toBeNull();
  } finally { store.close(); }
});

import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';

test('desk routes a tagged PR to the isolated queue before any cell exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'isolated-desk-'));
  try {
    const head = 'a'.repeat(40), risk = 'external-pr';
    const store = liveDeskStore(root);
    const { job } = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'TEST',
      params: { pr: '1234', head, risk } }, Date.now());
    store.write({ ...job, status: 'running', host: 'sim', startedAt: new Date().toISOString() });
    let sent: unknown;
    runJobOnce(root, job.key, Date.now, { expectedAttempt: 1, pregateBoundary: {
      seatState: root, pull: false,
      runner: { local: () => ({ rc: 0, stdout: head, stderr: '' }), ssh: () => { throw Error('Unexpected SSH'); } },
      gateway: { enqueue(_, input) { sent = input; }, result() { throw Error('Unexpected poll'); } },
    } });
    expect(sent).toMatchObject({ risk, target: 'high-risk', kind: 'pregate' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
