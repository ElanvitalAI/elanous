// SPOT-SOURCE-FROM-HQ (12-22: 44 workers of an image without a GitHub login died at the clone). Real git, a local stand-in for ssh, and an
// origin that does not exist: whatever works here worked without GitHub. HQ only fills the bucket (SPOT-SOURCE-FROM-BUCKET), a folder here;
// the worker's boot takes the source from it with the lines the real launch door wrote. Process lifecycle (setsid, double-fork, sync-busy, reaper,
// Windows, inherited-fd) N/A: every process is a short child of the test.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { failureHolds, loadSpotPolicy, offerArg, prepId, spotStepTimeoutMs, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const ORIGIN = 'https://github.invalid/owner/repo.git', MIRROR = 'mirror/repo.git', SEED = 'hq/repo.git';

function rig() {
  const root = mkdtempSync(join(tmpdir(), 'spot-source-')), bin = join(root, 'bin'), worker = join(root, 'worker'), hq = join(root, 'hq'), hqHome = join(root, 'home'), bucket = join(root, 'bucket'), source = join(root, 'source');
  for (const d of [bin, worker, hq, hqHome, bucket]) mkdirSync(d);
  const p = loadSpotPolicy(), offer = p.offers.find(o => o.provider === 'aws')!, key = join(root, 'key'), boot = join(root, 'boot');
  const base = { ELANOUS_CLOUD_CLI_DIR: bin, TMPDIR: root, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LANG: 'C' };
  const run = (home: string, cwd: string, cmd: string, ...args: string[]) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...base, HOME: home } });
  // Like a login on the worker: its own home, and nothing of the HQ environment.
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash\ncd '${worker}' && exec env -i PATH="$PATH" HOME='${worker}' ELANOUS_SOURCE_DIR='${source}' GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 bash -c "\${@: -1}"\n`);
  chmodSync(join(bin, 'ssh'), 0o755);
  writeFileSync(key, 'made-up'); writeFileSync(`${key}.pub`, 'ssh-ed25519 made-up');
  const put = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  put('eln', `[[ $1 == --version ]] && { echo ${'a'.repeat(40)}; exit; }; echo "export ${p.providers.joinKeySecret}='made-up'"`);
  // The bucket: a folder. A signed URL is the file itself, and what was asked is written down.
  put('aws', `B='${bucket}'; echo "$1 $2" >> '${root}/asked'
case "$1 $2" in
's3 cp') [[ $3 == - ]] && { cat >/dev/null; exit; }; [[ ! -e '${root}/bucket-closed' ]] || { echo 'upload failed: made up' >&2; exit 1; }; mkdir -p "$B/spot-source"; cp "$3" "$B/\${4#s3://*/}" ;;
's3 rm') rm "$B/\${3#s3://*/}" ;;
's3 presign') [[ ! -e '${root}/no-part-url' || $3 != */part-* ]] || exit 1; echo "file://$B/\${3#s3://*/}" ;;
's3api list-objects-v2') [[ ! -e '${root}/unreadable' ]] || { echo 'made-up refusal' >&2; exit 1; }; cd "$B" && for f in spot-source/*; do [[ ! -e $f ]] || printf '%s\\t%s\\n' "$(date -u -r "$f" +%Y-%m-%dT%H:%M:%S+00:00)" "$f"; done ;;
'ec2 describe-images') echo ami-made-up ;; 'ec2 describe-instances') echo 192.0.2.1 ;;
'ec2 run-instances') while (( $# )); do [[ $1 == --user-data ]] && cp "\${2#file://}" '${boot}'; shift; done; echo i-made-up ;; esac`);
  const git = (...args: string[]) => {
    const r = run(hqHome, hq, 'git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args);
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const land = (text: string) => { writeFileSync(join(hq, 'file'), text); git('add', 'file'); git('commit', '-qm', text); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  const first = land('old');
  const launch = () => { rmSync(boot, { force: true }); return run(hqHome, process.cwd(), 'bash', 'scripts/res/spot-actuator.sh', 'launch', 'spot-aws-sim',
    JSON.stringify({ ...offerArg(offer, p), sshKey: key, meshPeers: [], hqRepo: hq })); };
  // The full history is made on its own, not in a launch.
  const s = p.providers.source;
  const refresh = () => run(hqHome, process.cwd(), 'bash', 'scripts/res/spot-source-bundle.sh', hq, p.providers.joinBucket, p.providers.joinRegion, String(s.fullEveryH), String(s.keepDays), String(s.urlS), 'refresh');
  // The part of the boot script that brings the source, to its end.
  const bootSource = () => {
    const text = readFileSync(boot, 'utf8'), from = text.indexOf('SRC=/var/lib/elanous-source'), end = 'SOURCE_JOB=$!\n', to = text.indexOf(end, from) + end.length;
    expect(from).toBeGreaterThan(0); expect(text.indexOf('wait "$SOURCE_JOB"')).toBeLessThan(text.indexOf('spot-egress <<'));
    rmSync(source, { recursive: true, force: true });
    return spawnSync('bash', ['-c', `U=$(id -un)\ninstall() { mkdir -p "\${@: -1}"; }; chown() { :; }\n${text.slice(from, to).replaceAll('/var/lib/elanous-source', source)}wait "$SOURCE_JOB"`], { encoding: 'utf8', env: { ...process.env, ...base } });
  };
  return { root, refresh, hq, worker, bucket, source, land, git, first, launch, bootSource,
    objects: () => existsSync(join(bucket, 'spot-source')) ? readdirSync(join(bucket, 'spot-source')).sort() : [],
    asked: () => readFileSync(join(root, 'asked'), 'utf8'),
    fill: () => { if (!existsSync(join(bucket, 'spot-source'))) expect(refresh().status).toBe(0); const l = launch(); expect([l.status, l.stderr]).toEqual([0, '']); bootSource(); },
    onWorker: (...args: string[]) => run(worker, worker, 'git', ...args),
    send: () => run(hqHome, root, 'bash', resolve('scripts/res/spot-source.sh'), 'spot-sim', `~/${MIRROR}`, `~/${SEED}`, hq, ORIGIN),
    end: () => rmSync(root, { recursive: true, force: true }) };
}

test('without a GitHub login the worker clones and fetches main as HQ had it at launch; a push still names GitHub', () => {
  const r = rig();
  try {
    expect(r.onWorker('clone', '-q', '--branch', 'main', ORIGIN, 'before').status).not.toBe(0);
    r.fill(); expect(r.objects()).toHaveLength(1);
    // Main moves on: the next worker gets the same full history and only the commits since then.
    const tip = r.land('new'); r.fill();
    expect(r.objects().map(o => o.split('-')[0])).toEqual(['full', 'part']);
    // The image left a shallow mirror. A partial clone of that one never ended.
    r.onWorker('clone', '-q', '--bare', '--depth', '1', `file://${r.hq}`, MIRROR);
    const sent = r.send(); expect(sent.stderr).toBe('');
    expect(JSON.parse(sent.stdout)).toEqual({ main: tip });
    expect(r.onWorker('-C', MIRROR, 'rev-parse', '--is-shallow-repository').stdout.trim()).toBe('false');
    expect(readdirSync(r.source)).toEqual([]);
    expect(r.onWorker('clone', '-q', '--filter=blob:none', '--branch', 'main', ORIGIN, 'partial').status).toBe(0);
    expect(r.onWorker('clone', '-q', '--branch', 'main', ORIGIN, 'tree').status).toBe(0);
    const inTree = (...a: string[]) => r.onWorker('-C', 'tree', ...a).stdout.trim();
    expect([inTree('rev-parse', 'HEAD'), inTree('rev-parse', 'HEAD~1'), inTree('config', '--get', 'remote.origin.url')]).toEqual([tip, r.first, ORIGIN]);
    // Asking again after the source is used is safe.
    expect(r.send().status).toBe(0);
    // A push from the worker must fail in the open, never land in the mirror as if it had reached GitHub.
    expect(inTree('remote', 'get-url', '--push', 'origin')).toBe(ORIGIN);
    expect(r.onWorker('-C', 'tree', 'push', '-q', 'origin', 'HEAD:refs/heads/from-worker').status).not.toBe(0);
    expect(r.onWorker('-C', MIRROR, 'rev-parse', '--verify', '-q', 'refs/heads/from-worker').status).not.toBe(0);
  } finally { r.end(); }
});

test('machines that start together share one bundle of the newest commits', () => {
  const r = rig();
  try {
    r.fill(); r.land('new');
    const uploads = () => r.asked().split('\n').filter(l => l === 's3 cp').length, before = uploads();
    const p = loadSpotPolicy().providers, s = p.source, line = [r.hq, p.joinBucket, p.joinRegion, s.fullEveryH, s.keepDays, s.urlS].join(' ');
    const four = spawnSync('bash', ['-c', `for i in 1 2 3 4; do bash scripts/res/spot-source-bundle.sh ${line} >'${r.root}'/out$i & done; wait`],
      { encoding: 'utf8', env: { PATH: `${join(r.root, 'bin')}:${process.env.PATH}`, HOME: join(r.root, 'home'), TMPDIR: r.root, LANG: 'C' } });
    expect(four.stderr).toBe('');
    for (const i of [1, 2, 3, 4]) expect(JSON.parse(readFileSync(join(r.root, `out${i}`), 'utf8')).parts).toHaveLength(2);
    expect(uploads() - before).toBe(1);
  } finally { r.end(); }
});

test('a source that never came, or came damaged, fails the worker by name; HQ sends nothing in its place', () => {
  const r = rig();
  try {
    expect([r.send().status, r.send().stderr]).toEqual([1, expect.stringContaining('no source came from the bucket')]);
    r.refresh(); expect(r.launch().status).toBe(0);
    writeFileSync(join(r.bucket, 'spot-source', r.objects()[0]!), 'cut short');
    r.bootSource();
    const sent = r.send();
    expect([sent.status, sent.stderr]).toEqual([1, expect.stringContaining('part 0 did not arrive whole')]);
    expect(existsSync(join(r.worker, MIRROR))).toBe(false); expect(existsSync(join(r.worker, '.gitconfig'))).toBe(false);
  } finally { r.end(); }
});

test('without a full history no server starts, the launch says so at once, and the history is made for the next one', async () => {
  const r = rig();
  try {
    writeFileSync(join(r.root, 'bucket-closed'), '');
    expect([r.refresh().status, r.refresh().stderr]).toEqual([1, expect.stringContaining('full bundle could not be made or uploaded')]);
    rmSync(join(r.root, 'bucket-closed'));
    const refused = r.launch();
    expect([refused.status, refused.stderr]).toEqual([1, expect.stringContaining('no full history in the bucket yet')]);
    expect(r.asked()).not.toContain('run-instances');
    for (let i = 0; i < 100 && r.objects().length === 0; i++) await Bun.sleep(100);
    expect(r.objects()).toEqual([expect.stringContaining(`full-${r.first}-`)]);
    expect([r.launch().status, r.asked().includes('run-instances')]).toEqual([0, true]);
  } finally { r.end(); }
});

test('a launch does not wait while another process makes the full history, and only one makes it', () => {
  const r = rig();
  try {
    r.fill(); r.land('new');
    mkdirSync(join(r.root, `elanous-spot-source.${loadSpotPolicy().providers.joinBucket}.lock`));
    const second = r.refresh();
    expect([second.status, second.stderr]).toEqual([0, expect.stringContaining('another one is being made')]);
    expect(r.objects()).toHaveLength(1);
    expect(r.launch().status).toBe(0); expect(r.objects()).toHaveLength(2);
  } finally { r.end(); }
});

test('a bucket that cannot be read, a part without an address, a login among the committed files: no server, and the reason', () => {
  const r = rig();
  try {
    r.fill(); r.land('new'); const before = r.asked().split('run-instances').length;
    writeFileSync(join(r.root, 'unreadable'), '');
    expect([r.launch().status, r.launch().stderr]).toEqual([1, expect.stringContaining('the bucket could not be read: made-up refusal')]);
    rmSync(join(r.root, 'unreadable')); writeFileSync(join(r.root, 'no-part-url'), '');
    expect([r.launch().status, r.launch().stderr]).toEqual([1, expect.stringContaining('presign failed')]);
    rmSync(join(r.root, 'no-part-url'));
    writeFileSync(join(r.hq, '.env'), 'made-up'); r.git('add', '-f', '.env'); r.land('with a login');
    expect(r.launch().stderr).toContain('look like logins are committed: .env');
    expect(r.asked().split('run-instances')).toHaveLength(before);
  } finally { r.end(); }
});

test('every wait of a launch together fits the time the guardian gives it, and a maker ends before its lock may be taken', () => {
  const seconds = (text: string, re: RegExp) => [...text.matchAll(re)].reduce((sum, m) => sum + Number(m[1]), 0);
  const maker = readFileSync('scripts/res/spot-source-bundle.sh', 'utf8'), door = readFileSync('scripts/res/spot-actuator.sh', 'utf8');
  const from = door.indexOf('no joinBucket given'), launch = door.slice(from, door.indexOf('gcloud compute instances create', from));
  const waits = seconds(launch, /\btimeout (\d+) (?:aws|ssh)/g);
  expect(waits).toBeGreaterThan(seconds(launch, /timeout (\d+) aws ec2 wait/g));
  expect((seconds(maker, /^cap=(\d+);/gm) + waits) * 1000).toBeLessThan(spotStepTimeoutMs('launch', loadSpotPolicy()));
  expect(seconds(maker, /\|\| cap=(\d+)/g) + seconds(maker, /timeout -k (\d+)/g)).toBeLessThan(seconds(maker, /-mmin \+(\d+)/g) * 60);
});

test('a daily full history replaces the old one, and what is older than the keep time goes', () => {
  const r = rig();
  try {
    r.fill(); const old = r.objects()[0]!, p = loadSpotPolicy().providers.source;
    spawnSync('touch', ['-d', `${p.keepDays + 1} days ago`, join(r.bucket, 'spot-source', old)]);
    const tip = r.land('a week later');
    const again = spawnSync('bash', ['scripts/res/spot-source-bundle.sh', r.hq, 'b', 'r', String(p.fullEveryH), String(p.keepDays), String(p.urlS), 'refresh'],
      { encoding: 'utf8', env: { ...process.env, TMPDIR: r.root, PATH: `${join(r.root, 'bin')}:${process.env.PATH}` } });
    expect([again.status, again.stderr]).toEqual([0, '']);
    expect(r.objects()).toEqual([expect.stringContaining(`full-${tip}-`)]);
  } finally { r.end(); }
});

test('a mirror folder that links to a disk the machine does not have becomes a real one', () => {
  const r = rig();
  try {
    r.fill(); symlinkSync(join(r.root, 'no-such-disk'), join(r.worker, 'mirror'));
    const sent = r.send(); expect([sent.status, sent.stderr]).toEqual([0, '']);
    expect(r.onWorker('clone', '-q', '--branch', 'main', ORIGIN, 'tree').status).toBe(0);
  } finally { r.end(); }
});

test('an image whose main is on another line ends at the main of HQ', () => {
  const r = rig();
  try {
    r.onWorker('init', '-q', '--bare', '-b', 'main', MIRROR);
    const own = r.land('only in the image'); r.onWorker('-C', MIRROR, 'fetch', '-q', r.hq, '+HEAD:refs/heads/main');
    r.git('reset', '-q', '--hard', r.first);
    const tip = r.land('HQ went another way'); r.fill();
    expect(JSON.parse(r.send().stdout)).toEqual({ main: tip });
    expect(r.onWorker('-C', MIRROR, 'cat-file', '-e', own).status).not.toBe(0);
  } finally { r.end(); }
});

test('no main at HQ, or a mirror path that is something else, stops before the worker is changed', () => {
  const r = rig();
  try {
    r.fill();
    mkdirSync(join(r.worker, MIRROR), { recursive: true });
    expect(r.send().status).toBe(1);
    rmSync(join(r.worker, 'mirror'), { recursive: true });
    r.git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(r.send().status).toBe(1);
    expect(existsSync(join(r.worker, '.gitconfig'))).toBe(false);
  } finally { r.end(); }
});

test('onboarding puts the source in place before it judges the tree, and names a failure', async () => {
  const onboard = async (status: number) => {
    const root = mkdtempSync(join(tmpdir(), 'spot-source-node-')), world = spotWorld(root, { relayRoom: async () => ({ slots: 0 }) });
    try {
      world.setPressure(true);
      const base = world.deps(), args: unknown[] = [];
      const d = { ...base, hqRepo: () => '/hq/repo.git', gateMirror: () => `~/${MIRROR}`, spotAsync: undefined,
        spot: ((step, host, offer) => {
          if (step !== 'source') return base.spot(step, host, offer);
          world.calls.push(`source:${host}`); args.push(offer);
          return { status, stdout: JSON.stringify({ main: 'a'.repeat(40) }), stderr: status ? 'source: no source came from the bucket' : '' };
        }) as typeof base.spot };
      await world.walk('guardian-spot-workers', d);
      const calls = world.calls.map(c => c.split(':')[0]!);
      return { order: ['source', 'source-tree-1'].map(c => calls.indexOf(c)), args, failed: world.events().filter(e => e.kind === 'onboard-fail').map(e => [e.step, e.reason]) };
    } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
  };
  const good = await onboard(0);
  expect(good.order[0]).toBeGreaterThanOrEqual(0);
  expect(good.order[1]).toBeGreaterThan(good.order[0]!);
  expect(good.args[0]).toMatchObject({ gateMirror: `~/${MIRROR}`, hqRepo: '/hq/repo.git', origin: expect.stringMatching(/^https:/) });
  const bad = await onboard(1);
  expect(bad.order[1]).toBe(-1);
  expect(bad.failed[0]).toEqual(['sanitize', 'source: no source came from the bucket']);
}, 60_000);

test('repairing only scripts/res/spot-source.sh changes prepId and allows retry for the same failed rows', () => {
  const tmpRepo = mkdtempSync(join(tmpdir(), 'spot-prep-source-'));
  try {
    mkdirSync(join(tmpRepo, 'scripts'), { recursive: true });
    cpSync(resolve('scripts/res'), join(tmpRepo, 'scripts/res'), { recursive: true });
    symlinkSync(resolve('src'), join(tmpRepo, 'src'));
    symlinkSync(resolve('graphs'), join(tmpRepo, 'graphs'));
    const policy = loadSpotPolicy();
    const offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const before = prepId(tmpRepo);
    expect(before).toBe(prepId());
    const now = new Date('2026-12-23T00:00:00Z');
    const rows: SpotWorker[] = Array.from({ length: policy.scaleUp.providerStop.failures }, (_, i) => {
      const at = new Date(+now - (i + 1) * (policy.scaleUp.failureBackoffMin + 5) * 60_000).toISOString();
      return {
        stage: 'pregate',
        host: `spot-fail-${i}`,
        offerId: offer.id,
        provider: offer.provider,
        market: offer.market,
        region: offer.region,
        zone: offer.zone,
        type: offer.type,
        imageFamily: offer.imageFamily,
        instanceId: '',
        publicIp: '',
        tailnetIp: '',
        hourlyUsd: offer.maxHourlyUsd,
        prepId: before,
        state: 'failed',
        launchedAt: at,
        stateAt: at,
        failureAt: at,
        endedAt: at,
        failureWhy: 'onboard sanitize exit 1: source: main could not be pushed',
      };
    });
    const kind = `${offer.provider}/${offer.imageFamily}`;
    expect(failureHolds({ workers: rows }, policy, now, before).get(kind)).toStartWith('stopped:');
    const senderPath = join(tmpRepo, 'scripts', 'res', 'spot-source.sh');
    writeFileSync(senderPath, `${readFileSync(senderPath, 'utf8')}\n# sender repair\n`);
    const after = prepId(tmpRepo);
    expect(after).not.toBe(before);
    expect(failureHolds({ workers: rows }, policy, now, after).size).toBe(0);
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true });
  }
});
