import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { expectSpot, spotSeat } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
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
    writeFileSync(file('key'), 'test'); writeFileSync(file('key.pub'), 'test');
    expect(launch({ ...offerArg(aws, policy), sshKey: file('key'), meshPeers: [] }).status).toBe(0);
    expect(read('request')).toContain('HttpPutResponseHopLimit=1');
    const boot = read('boot');
    for (const hosts of ['github', 'packages', 'derp']) {
      for (const name of gateway.egress[hosts] as string[]) expect(boot).toContain(name);
    }
    expect(boot.indexOf('systemctl enable --now spot-egress')).toBeLessThan(boot.indexOf('tailscale up'));
    // Exercise the actual generated guest program with synthetic DNS and a recording kernel boundary.
    fake('getent', 'if [[ $1 == group ]]; then echo s:x:123:; else printf "10.1.2.3 STREAM\\n1.2.3.4 STREAM\\n"; fi');
    fake('nft', 'cat > "$HOME/rules"');
    const run = spawnSync('bash', [], { input: boot.split("<<'FIREWALL'\n")[1]!.split('\nFIREWALL')[0],
      env: { ...process.env, PATH: root + ':' + process.env.PATH, HOME: root } });
    expect(run.status).toBe(0);
    const rules = read('rules');
    expect(rules).toContain('hook output priority filter; policy drop');
    expect(rules).toContain('hook forward priority filter; policy drop');
    expect(rules).toContain('meta skgid 123 ip daddr 169.254.169.254');
    expect(rules).toMatch(/10\.0\.0\.0\/8.*169\.254\.0\.0\/16.*counter drop\s+ip daddr \{ 1\.2\.3\.4,10\.1\.2\.3 \} tcp dport 443 accept/);
    mkdirSync(file('spot-workers'));
    writeFileSync(file('spot-workers/facts.json'), JSON.stringify({ at: now.toISOString(), monthSpendUsd: 0,
      spotMonthUsd: 0, leases: [], load: {}, autoscale: null }));
    let arg: Record<string, unknown> = {};
    const d = { root, policy, now, replacementStage: 'high-risk', newHost: () => 'spot-sim-cell',
      newWorkHold: () => null, meter: () => {}, ratesTsv: () => '', spot(step: string, _: string, args: typeof arg) {
        if (step === 'launch') arg = args;
        return { status: 0, stdout: JSON.stringify({ usd: 0.01, score: 9, instanceId: 'i-12345678' }), stderr: '' };
      } } as unknown as SpotDeps;
    expect((await nodeLaunch(d, aws)).outcome).toBe('ok');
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
