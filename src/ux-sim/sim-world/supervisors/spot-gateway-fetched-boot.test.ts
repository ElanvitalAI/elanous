// SPOT-GATEWAY-BOOT-FETCHED
// Done-when: An ordinary worker image starts on the pull road: every login the image could hold goes first, source and program come from the private bucket, the firewall shuts, then the cell starts.
// Done-when: Without a program or a history in the bucket no server is started, and the reason is said.
// Done-when: A job for such a spot brings only the commits newer than its source, and the spot reads the older ones from its own mirror.
// Done-when: A machine nobody can log in to writes its own state on the console, also when its worker is dead.
// The launch door, git and the boot's own shell lines are real; the cloud and the bucket are stand-ins. No machine was started for this.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitText, lendSource } from '../../../kit/compute-grant/spot-hq.js';
import { fetchFleetSource } from '../../../kit/compute-grant/spot-fleet.js';
import { loadSpotPolicy, offerArg, transportArgs, type SpotWorker } from '../../../res-graphs/spot-workers.js';

const root = mkdtempSync(join(tmpdir(), 'gw-boot-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const identity = ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid'];
const commit = (repo: string, text: string) => { writeFileSync(join(repo, 'file'), text); gitText(repo, ['add', 'file']); gitText(repo, [...identity, 'commit', '-qm', text]); return gitText(repo, ['rev-parse', 'HEAD']); };
const makeRepo = (name: string) => { const repo = join(root, name); mkdirSync(repo); gitText(repo, ['init', '-q', '-b', 'main']); return repo; };

test('an ordinary image boots clean, takes its files, shuts the firewall and only then starts the cell', () => {
  const policy = loadSpotPolicy(), offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!, bin = join(root, 'bin'), boot = join(root, 'boot');
  mkdirSync(bin);
  const repo = makeRepo('hq'), main = commit(repo, 'main');
  gitText(repo, ['update-ref', 'refs/remotes/origin/main', main]);
  const put = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const lists = { relay: 'pl-a', github: 'pl-b', npm: 'pl-c', bun: 'pl-d', s3: 'pl-f' };
  const group = { SecurityGroups: [{ IpPermissions: [], IpPermissionsEgress: [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443, IpRanges: [], Ipv6Ranges: [], UserIdGroupPairs: [],
    PrefixListIds: Object.values(lists).map(PrefixListId => ({ PrefixListId })) }] }] };
  writeFileSync(join(root, 'group'), JSON.stringify(group));
  const full = `spot-source/full-${main}-${'c'.repeat(64)}.bundle`, pack = `spot-source/pack-aarch64-2.39-${main}-${'d'.repeat(64)}.tar.zst`;
  put('aws', `echo "$*" >> '${root}/asked'
    case "$1 $2" in
    'sts get-caller-identity') echo 111111111111 ;;
    'ec2 describe-security-groups') cat '${root}/group' ;;
    'ec2 get-managed-prefix-list-entries') echo '{"Entries":[{"Cidr":"192.0.2.0/24"}]}' ;;
    's3api list-objects-v2') if [[ $* == *spot-source/pack-* && -s '${root}/deaf' ]]; then n=$(cat '${root}/deaf'); if ((n > 0)); then echo $((n - 1)) > '${root}/deaf'; exit 1; fi; fi
      while read -r k; do printf '%s\\t%s\\n' "$(date -u +%Y-%m-%dT%H:%M:%S+00:00)" "$k"; done < '${root}/objects' ;;
    's3 presign') echo "https://fixture.s3.ap-northeast-2.amazonaws.com/\${3#s3://*/}?X-Amz-Credential=made-up&X-Amz-Expires=900" ;;
    'ec2 describe-images') echo ami-1234 ;;
    'ec2 run-instances') while [[ $1 != --user-data ]]; do shift; done; cp "\${2#*://}" '${boot}'; echo i-12345678 ;;
    esac`);
  put('ssh', `echo "$*" >> '${root}/ssh.log'; cat >/dev/null`);
  Object.assign(policy.gateway!, { prefixes: { gcs: '', ...lists }, store: 's3', boot: 'fetched', admin: 'keeper@relay-host', group: 'sg-abcdef' });
  const worker = { ...offer, offerId: offer.id, host: 'spot-sim-worker', state: 'launching', transport: 'gateway', roles: ['test'], instanceId: null } as unknown as SpotWorker;
  const args = { ...offerArg(offer, policy), hqRepo: repo, wantSha: main, sourceDir: 'elanous-hq/repo', ...transportArgs(policy, worker) };
  const launch = (objects: string[]) => {
    rmSync(boot, { force: true }); writeFileSync(join(root, 'objects'), objects.map(o => o + '\n').join(''));
    return spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', worker.host, JSON.stringify(args)], { encoding: 'utf8', env: { ...process.env, HOME: root, TMPDIR: root, ELANOUS_CLOUD_CLI_DIR: bin } });
  };
  const noProgram = launch([full]);
  expect([noProgram.status === 0, noProgram.stderr.includes('no ready made program'), existsSync(boot)]).toEqual([false, true, false]);
  // A bucket that does not answer is not «there is no pack»: it is asked a second time, and the refusal says which of the two it was.
  writeFileSync(join(root, 'deaf'), '2');
  const deaf = launch([full, pack]);
  expect([deaf.status === 0, deaf.stderr.includes('did not answer twice'), existsSync(boot)]).toEqual([false, true, false]);
  writeFileSync(join(root, 'deaf'), '1');
  const r = launch([full, pack]);
  expect([r.status, r.stderr]).toEqual([0, '']);

  const raw = readFileSync(boot);
  expect(raw.length).toBeLessThanOrEqual(16_384);
  const text = Buffer.from(raw[0] === 0x1f ? Bun.gunzipSync(raw) : raw).toString('utf8');
  writeFileSync(join(root, 'boot.sh'), text);
  expect(spawnSync('bash', ['-n', join(root, 'boot.sh')], { encoding: 'utf8' }).stderr).toBe('');
  // The machine says how it is on its console: one line of numbers, also when the worker is dead.
  const say = join(root, 'say.sh'), said = join(root, 'console');
  writeFileSync(say, text.split("<<'SAY'\n")[1]!.split('\nSAY\n')[0]!);
  put('systemctl', `case "$*" in *ActiveState*) cat '${root}/active' ;; *NRestarts*) echo 2 ;; *Result*) echo exit-code ;; *User*) echo worker ;; *) echo 137 ;; esac`);
  put('runuser', 'shift 3; exec "$@"'); put('getent', 'echo "192.0.2.7 STREAM relay"'); put('curl', "printf '000 Could not connect'");
  put('journalctl', `cat <<'LINES'
spot-cell.service: Scheduled restart job, restart counter is at 2.
51 |     const secret = 'a line of the program';
         ^
error: Cannot load the program at https://files.example.invalid/x?X-Amz-Signature=made-up
token ${'q'.repeat(40)}
LINES`);
  const tell = (active: string, ...more: string[]) => {
    writeFileSync(join(root, 'active'), active); rmSync(said, { force: true });
    expect(spawnSync('bash', [say, said, ...more], { env: { PATH: `${bin}:${process.env.PATH}`, RELAY: 'https://relay.example.invalid' } }).status).toBe(0);
    return readFileSync(said, 'utf8');
  };
  expect(tell('active')).toMatch(/^spot-vitals \d{4}-\S+Z up_s=\d+ load=[\d.]+ free_mb=\d+ disk=\d+% worker=active exit=137\n$/);
  // A worker that fell, and any worker in its first minutes, adds how it ended, whether the relay answers it, and its own words without code, signature or token.
  for (const heard of [tell('failed'), tell('active', 'first')]) {
    expect(heard.split('\n').slice(1)).toEqual(['spot-worker starts=3 result=exit-code name=192.0.2.7 relay=000 Could not connect',
      'spot-worker: error: Cannot load the program at https://files.example.invalid/x?', 'spot-worker: token (long)', '']);
  }
  // It starts again when it falls, so the identity stays; and no package server is waited for on this road.
  expect(text).toMatch(/OOMPolicy=continue .*--unit=spot-cell .*Restart=on-failure/);
  expect(text).not.toContain('rm -f /run/spot-id\n');
  expect(text).not.toContain('apt-get');
  const at = (part: string) => { expect(text).toContain(part); return text.indexOf(part); };
  const order = [at('systemctl mask --now ssh.socket'), at('rm -rf "$old"'), at('/0.bundle"'), at('wait "$SOURCE_JOB" "$PACK_JOB"'), at('bash /run/spot-source'), at("spot-egress <<'FIREWALL'"), at('/run/spot-id\n'), at('--unit=spot-cell')];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // Who may ask docker is root there: the worker's user leaves those groups before the worker starts.
  expect(at('for g in docker lxd; do gpasswd -d')).toBeLessThan(at('--unit=spot-cell'));
  expect(text).toContain("store='192.0.2.0/24'");
  expect(text).not.toMatch(/tailscale up|auth-key|authorized_keys|ssh-ed25519|systemctl start tailscaled/);
  expect(readFileSync(join(root, 'asked'), 'utf8')).not.toMatch(/spot-join|--key-name/);
  expect(readFileSync(join(root, 'ssh.log'), 'utf8')).toMatch(/keeper@relay-host \S*bun \S+elanous\.mjs grant spot expect/);

  // The cleaning lines themselves, on a home that holds what an image could hold.
  const home = join(root, 'worker'), used = ['.ssh/authorized_keys', '.git-credentials', '.config/gh/hosts.yml', '.claude/.credentials.json', '.cache/elanous_brain_relay_token', '.elanous/secrets/x', '.gitconfig'];
  for (const f of [...used, 'keep']) { mkdirSync(join(home, f, '..'), { recursive: true }); writeFileSync(join(home, f), 'made-up'); }
  const loop = text.slice(at('for old in /var/lib/tailscale'), at('install -d -m 700 -o "$U"')).replaceAll('/root/', root + '/rooms/').replaceAll('/var/lib/', root + '/lib/');
  expect(spawnSync('bash', ['-c', loop], { env: { PATH: process.env.PATH, HD: home } }).status).toBe(0);
  expect([...used, 'keep'].filter(f => existsSync(join(home, f)))).toEqual(['keep']);
}, 30_000);

test('a job brings only what is newer than the source of the spot, and is read there on top of it', () => {
  const repo = makeRepo('source'), base = commit(repo, 'x'.repeat(20_000)), main = commit(repo, 'newer'), file = join(root, 'job.bundle');
  gitText(repo, ['checkout', '-q', '-b', 'work', base]);
  const head = commit(repo, 'work'), job = { id: 'job-1', main, head, base };
  for (const sha of [main, head]) gitText(repo, ['update-ref', `refs/spot/job-1/${sha}`, sha]);
  gitText(repo, ['bundle', 'create', file, `refs/spot/job-1/${main}`, `refs/spot/job-1/${head}`, '^' + base]);
  const home = join(root, 'spot'), mirror = join(home, '.cache/elanous/spot-source.git');
  mkdirSync(mirror, { recursive: true });
  gitText(mirror, ['init', '-q', '--bare']);
  gitText(mirror, ['fetch', '-q', repo, base + ':refs/heads/main']);
  const there = makeRepo('job');
  expect(() => fetchFleetSource(there, file, job)).toThrow();
  lendSource(there, job, home);
  fetchFleetSource(there, file, job);
  expect([gitText(there, ['rev-parse', 'refs/spot/base']), gitText(there, ['show', base + ':file']).length]).toEqual([head, 20_000]);
  // Main is the version the machine came with: git leaves it out of the bundle, and the job reads it from the machine's own source.
  const same = join(root, 'same.bundle'), next = makeRepo('job-same');
  gitText(repo, ['update-ref', `refs/spot/job-1/${base}`, base]);
  gitText(repo, ['bundle', 'create', same, `refs/spot/job-1/${base}`, `refs/spot/job-1/${head}`, '^' + base]);
  lendSource(next, job, home); fetchFleetSource(next, same, { ...job, main: base });
  expect([gitText(next, ['rev-parse', 'origin/main']), gitText(next, ['rev-parse', 'refs/spot/base'])]).toEqual([base, head]);
  expect(() => lendSource(there, { base: 'f'.repeat(40) }, home)).toThrow();
});
