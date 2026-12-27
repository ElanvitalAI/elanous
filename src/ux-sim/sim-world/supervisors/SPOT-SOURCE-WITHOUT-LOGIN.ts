import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadSourceTreePolicy, sanitizeSourceTree, type SourceTreeExec } from '../../../kit/remote-hand/cloud-vm-ready.js';
import { loadSpotPolicy, offerArg } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function exercise(ctx: SimWorldScenarioContext, damage: '' | 'missing' | 'hash'): SimWorldScenarioOutcome {
  const root = join(ctx.universeRoot, 'source-proof'), hq = join(root, 'hq'), home = join(root, 'worker');
  const bin = join(root, 'bin'), bucket = join(root, 'bucket'), source = join(root, 'source'), boot = join(root, 'boot');
  for (const dir of [hq, home, bin, bucket]) mkdirSync(dir, { recursive: true });
  const policy = loadSpotPolicy(), provider = policy.providers, offer = policy.offers.find(o => o.provider === 'aws')!;
  const env = { ...process.env, HOME: home, TMPDIR: root, ELANOUS_CLOUD_CLI_DIR: bin, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'config'), GIT_TERMINAL_PROMPT: '0', PATH: `${bin}:${process.env.PATH}`, LANG: 'C' };
  const run = (cmd: string, args: string[], cwd = root) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  const git = (cwd: string, ...args: string[]) => {
    const r = run('git', ['-c', 'user.name=Simulation', '-c', 'user.email=simulation', ...args], cwd);
    if (r.status !== 0) throw new Error(`git: ${r.stderr}`);
    return r.stdout.trim();
  };
  const put = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  put('ssh', `cd '${home}' && exec env -i PATH="$PATH" HOME='${home}' ELANOUS_SOURCE_DIR='${source}' GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL='${home}/config' GIT_TERMINAL_PROMPT=0 bash -c "\${@: -1}"`);
  put('eln', `[[ $1 == --version ]] && { echo ${'a'.repeat(40)}; exit; }; echo "export ${provider.joinKeySecret}='made-up'"`);
  put('aws', `B='${bucket}'
case "$1 $2" in
's3 cp') [[ $3 == - ]] && { cat >/dev/null; exit; }; mkdir -p "$B/spot-source"; cp "$3" "$B/\${4#s3://*/}" ;;
's3 rm') rm "$B/\${3#s3://*/}" ;;
's3 presign') echo "file://$B/\${3#s3://*/}" ;;
's3api list-objects-v2') cd "$B" && for f in spot-source/*; do [[ ! -e $f ]] || printf '%s\\t%s\\n' "$(date -u -r "$f" +%Y-%m-%dT%H:%M:%S+00:00)" "$f"; done ;;
'ec2 describe-images') echo ami-made-up ;; 'ec2 describe-instances') echo 192.0.2.1 ;;
'ec2 run-instances') while (( $# )); do [[ $1 == --user-data ]] && cp "\${2#file://}" '${boot}'; shift; done; echo i-made-up ;; esac`);
  put('sha256sum', 'if [ "$1" = -c ]; then read -r sum file; got=$(shasum -a 256 "$file"); [ "${got%% *}" = "$sum" ]; else exec shasum -a 256 "$@"; fi');
  put('uname', 'echo Linux');
  put('bun', 'mkdir -p node_modules/.bin node_modules/node-pty\nprintf "module.exports = {}\\n" > node_modules/node-pty/index.js\nprintf "#!/bin/sh\\nexit 0\\n" > node_modules/.bin/tsc\nchmod +x node_modules/.bin/tsc');
  const key = join(root, 'key'); writeFileSync(key, 'made-up'); writeFileSync(`${key}.pub`, 'ssh-ed25519 made-up');
  git(hq, 'init', '-b', 'main');
  writeFileSync(join(hq, 'bun.lock'), 'fixture\n'); writeFileSync(join(hq, '.gitignore'), 'node_modules/\n');
  git(hq, 'add', '.'); git(hq, 'commit', '-m', 'fixture');
  const head = git(hq, 'rev-parse', 'HEAD'); git(hq, 'update-ref', 'refs/remotes/origin/main', head);
  const privateFixture = 'synthetic-private-example';
  writeFileSync(join(hq, 'id_rsa'), privateFixture);
  git(hq, 'config', 'remote.origin.url', `https://${privateFixture}@github.invalid/owner/repo.git`);
  const sp = provider.source;
  const refresh = () => run('bash', [resolve('scripts/res/spot-source-bundle.sh'), hq, provider.joinBucket, provider.joinRegion, String(sp.fullEveryH), String(sp.keepDays), String(sp.urlS), 'refresh']);
  const launch = () => run('bash', [resolve('scripts/res/spot-actuator.sh'), 'launch', 'spot-aws-sim', JSON.stringify({ ...offerArg(offer, policy), sshKey: key, meshPeers: [], hqRepo: hq })]);
  const bootSource = () => {
    const text = readFileSync(boot, 'utf8'), from = text.indexOf('SRC=/var/lib/elanous-source'), end = 'SOURCE_JOB=$!\n', to = text.indexOf(end, from) + end.length;
    if (from < 0 || to < end.length) throw new Error('source boot lines missing');
    rmSync(source, { recursive: true, force: true });
    return run('bash', ['-c', `U=$(id -un)\ninstall() { mkdir -p "\${@: -1}"; }; chown() { :; }\n${text.slice(from, to).replaceAll('/var/lib/elanous-source', source)}wait "$SOURCE_JOB"`]);
  };
  const treePolicy = { ...loadSourceTreePolicy(), checkout: 'repo', lockFile: 'bun.lock', installStamp: 'node_modules/.stamp' };
  const send = () => run('bash', [resolve('scripts/res/spot-source.sh'), 'spot-sim', '~/mirror', '~/repo', hq, treePolicy.origin]);
  const sourceRun: SourceTreeExec = (_host, script, args) => {
    const r = spawnSync('bash', ['-s', '--', ...args], { input: script, env, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const made = refresh(), started = launch();
  if (made.status !== 0 || started.status !== 0) return { ok: false, reason: 'source-setup-failed', diff: `${made.stderr}\n${started.stderr}` };
  const object = join(bucket, 'spot-source', readdirSync(join(bucket, 'spot-source'))[0]!);
  const original = readFileSync(object);
  if (damage === 'missing') writeFileSync(object, '');
  if (damage === 'hash') writeFileSync(object, 'corrupt');
  bootSource();
  const sent = send();
  if (damage) {
    const rejected = sent.status !== 0 && sent.stderr.includes('part 0 did not arrive whole') && !existsSync(join(home, 'mirror'));
    writeFileSync(object, original); bootSource();
    const retried = send(), repeated = send();
    const after = retried.status === 0 ? git(root, `--git-dir=${join(home, 'mirror')}`, 'rev-parse', 'refs/heads/main') : '';
    ctx.recorder.event('spot-source.rejected', { damage, rejected, retry: retried.status, repeated: repeated.status, after });
    return rejected && retried.status === 0 && repeated.status === 0 && after === head
      ? { ok: true } : { ok: false, reason: 'bad-bundle-admitted', diff: JSON.stringify({ sent: sent.stderr, retried: retried.stderr, repeated: repeated.stderr, after }) };
  }
  if (sent.status !== 0) return { ok: false, reason: 'send-failed', diff: sent.stderr };
  const named = JSON.parse(sent.stdout) as { main: string };
  const result = sanitizeSourceTree('spot-sim', 'linux', treePolicy, sourceRun, named.main);
  const tree = join(home, 'repo'), got = git(tree, 'rev-parse', 'HEAD');
  const files = git(tree, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
  const inspector = join(root, 'inspector'); git(root, 'init', '--bare', inspector);
  git(root, `--git-dir=${inspector}`, 'fetch', object, 'refs/elanous/*:refs/seed/*');
  const contents = git(root, `--git-dir=${inspector}`, 'log', '-p', '--all');
  const safe = !contents.includes(privateFixture) && files.every(f => !/(^|\/)(\.gitconfig|\.netrc|id_rsa|id_ed25519|credentials)$/i.test(f));
  const withoutExpectedHead = sanitizeSourceTree('spot-sim', 'linux', treePolicy, sourceRun);
  writeFileSync(join(hq, 'later.txt'), 'later\n'); git(hq, 'add', 'later.txt'); git(hq, 'commit', '-m', 'later');
  const later = git(hq, 'rev-parse', 'HEAD'); git(hq, 'update-ref', 'refs/remotes/origin/main', later);
  const stale = sanitizeSourceTree('spot-sim', 'linux', treePolicy, sourceRun, later);
  const nextLaunch = launch(); if (nextLaunch.status === 0) bootSource();
  const nextSend = nextLaunch.status === 0 ? send() : nextLaunch;
  const caughtUp = nextSend.status === 0 ? sanitizeSourceTree('spot-sim', 'linux', treePolicy, sourceRun, later) : null;
  const current = git(tree, 'rev-parse', 'HEAD');
  const noLogin = !/https?:\/\/[^/\s]+@/i.test(readFileSync(join(home, 'config'), 'utf8'));
  ctx.recorder.event('spot-source.received', { result, named: named.main, got, withoutExpectedHead, stale, caughtUp, current, noLogin, safe });
  return result.ok && named.main === head && got === head && noLogin && safe && !withoutExpectedHead.ok && withoutExpectedHead.detail === 'source-head-missing'
    && !stale.ok && stale.detail === 'bundle-head-mismatch' && nextSend.status === 0 && caughtUp?.ok && current === later
    ? { ok: true } : { ok: false, reason: 'source-not-ready', diff: JSON.stringify({ result, named, got, withoutExpectedHead, stale, nextSend: nextSend.stderr, caughtUp, current, later, noLogin, safe }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SPOT-SOURCE-WITHOUT-LOGIN', title: 'HQ sends the exact source commit without GitHub credentials', run: async ctx => exercise(ctx, '') },
  { id: 'SPOT-SOURCE-BUNDLE-MISSING', title: 'An empty source bundle fails closed', run: async ctx => exercise(ctx, 'missing') },
  { id: 'SPOT-SOURCE-BUNDLE-HASH', title: 'A damaged source bundle fails closed', run: async ctx => exercise(ctx, 'hash') },
];
