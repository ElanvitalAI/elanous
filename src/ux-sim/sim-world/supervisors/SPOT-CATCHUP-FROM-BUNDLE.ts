// SPOT-CATCHUP-FROM-BUNDLE — the real scripts (spot-pack.sh, its maker and taker, the launch and version steps of spot-actuator.sh) over a
// folder that stands for the bucket and folders that stand for the servers. No network, no cloud, no login.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { keptBun } from '../../../kit/server-bun/index.js';
import { catchupStep, latePackKinds, loadSpotPolicy, offerArg, refusedPacks, launchSha, startSpotPacks, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..'), BOX = 'aarch64-2.39', SRC = 'source/repo';
/** A text of the kind the golden image refuses, put together here so that this file holds none. */
const SECRETISH = `AKIA${'Q'.repeat(16)}`;

function world(universe: string) {
  const bin = join(universe, 'bin'), bucket = join(universe, 'bucket/spot-source'), home = (h: string) => join(universe, h), log = join(universe, 'log');
  for (const d of [bin, bucket, home('hq')]) mkdirSync(d, { recursive: true });
  const tool = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home('hq'), TMPDIR: universe, ELANOUS_CLOUD_CLI_DIR: bin, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C', NODE_ENV: process.env.NODE_ENV ?? 'test' };
  const sh = (cmd: string, args: string[], input = '') => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', input, env });
  // Like a login on that server: its own home and its own kind of machine.
  tool('ssh', `while [[ $1 == -* ]]; do [[ $1 == -o ]] && shift; shift; done; h=$1; shift; [[ ! -e ${universe}/$h/slow || $* != *'bash -s -- '* ]] || exec sleep 600; [[ -d ${universe}/$h ]] || exit 255; echo "ssh $h" >> ${log}; cd ${universe}/$h && exec env -i PATH="$PATH" HOME="${universe}/$h" BOX="$(cat ${universe}/$h/box)" GIT_CONFIG_NOSYSTEM=1 LANG=C bash -c "$*"`);
  tool('uname', '[[ ${1:-} == -m && -n ${BOX:-} ]] && echo "${BOX%-*}" || /usr/bin/uname "$@"');
  tool('getconf', '[[ $1 == GNU_LIBC_VERSION && -n ${BOX:-} ]] && echo "glibc ${BOX#*-}" || /usr/bin/getconf "$@"');
  tool('sudo', '[[ $1 == -n ]] && shift; exec "$@"'); for (const t of ['systemctl', 'loginctl', 'unshare', 'chown', 'tailscale']) tool(t, 'exit 0');
  for (const t of ['ps', 'df']) tool(t, `[[ ! -e $HOME/${t}-says ]] || exec cat $HOME/${t}-says; exec /bin/${t} "$@"`);
  tool('install', 'mkdir -p "${@: -1}"');
  tool('systemd-run', 'case " $* " in *" --scope "*) echo 67108864; exit;; esac; while [[ $1 != bash ]]; do shift; done; exec "$@"');
  tool('eln', `[[ -n \${TREE:-} || ! -e $HOME/.local/share/elanous/current/broken ]] || exit 1; case "$1" in --version) cat "$HOME/.local/share/elanous/current/commit" 2>/dev/null || echo ${'a'.repeat(40)};; self-update) echo "built $(basename "$HOME")" >> ${log}; w=$(git -C "$HOME/${SRC}" rev-parse HEAD); cd "$HOME/.local/share/elanous"; v=0.0.1-\${w:0:12}; [[ ! -e versions/$v ]] || v+=-again; mkdir -p "versions/$v/node_modules/elanous"; echo "$w" > "versions/$v/commit"; ln -sfn "versions/$v" current;; secret) echo "export ${loadSpotPolicy().providers.joinKeySecret}='made-up'";; esac`);
  tool('node', 'echo 25.0.1');
  tool('bun', `[[ $1 == install ]] && exit; [[ $1 != bin/elanous.mjs ]] || { shift; echo "from the checkout $(basename "$HOME")" >> ${log}; TREE=1 exec eln "$@"; }; exec ${process.execPath} "$@"`);
  // The bucket: a folder. A GET address is the file itself; the upload address is the real one, and curl puts it into the folder.
  tool('aws', `B=${universe}/bucket;  case "$1 $2" in
's3 cp') cat > /dev/null ;; 's3 rm') rm -f "$B/\${3#s3://*/}" ;;
's3 presign') [[ ! -e ${universe}/flag-no-answer ]] || { echo https://bucket.sim.invalid/x; exit; }; [[ ! -e ${universe}/flag-expired ]] || B=/nowhere; echo "file://$B/\${3#s3://*/}" ;;
's3api list-objects-v2') [[ ! -e ${universe}/flag-unread ]] || exit 1; cd "$B" && for f in spot-source/pack-*; do [[ ! -e $f ]] || printf '%s\\t%s\\n' "$(date -u -r "$f" +%Y-%m-%dT%H:%M:%S)" "$f"; done ;;
's3api head-object') while [[ $1 != --key ]]; do shift; done; stat -c %s "$B/$2" ;;
'configure export-credentials') echo '{"AccessKeyId":"made-up","SecretAccessKey":"made-up"}' ;;
'ec2 describe-images') echo ami-made-up ;; 'ec2 describe-instances') echo 192.0.2.1 ;;
'ec2 run-instances') while (( $# )); do [[ $1 == --user-data ]] && cp "\${2#file://}" ${universe}/boot; shift; done; echo i-made-up ;; esac`);
  tool('curl', `case " $* " in *" -T "*) u=$(sed -n 's/^url = "\\(.*\\)"$/\\1/p'); [[ $u == *X-Amz-Signature=* ]] || exit 22; k=\${u#*spot-source/}; while [[ $1 != -T ]]; do shift; done; cp "$2" "${bucket}/\${k%%\\?*}"; echo upload >> ${log}; exit;; *file://*) ;; *) exit 28;; esac; exec /usr/bin/curl "$@"`);
  const git = (h: string, ...a: string[]) => { const r = sh('git', ['-C', join(home(h), SRC), '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a]); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const put = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };

  /** A server: its installed version is the one its checkout stands at. */
  const server = (h: string, commit: string | null, box = BOX) => {
    const share = join(home(h), '.local/share/elanous'); mkdirSync(join(home(h), '.elanous/spot'), { recursive: true }); put(join(home(h), 'box'), box);
    assert.equal(sh('git', ['clone', '-q', join(universe, 'origin'), join(home(h), SRC)]).status, 0);
    if (commit) git(h, 'checkout', '-q', '--detach', commit);
    const at = git(h, 'rev-parse', 'HEAD'), v = `0.0.1-${at.slice(0, 12)}`, app = join(share, 'versions', v, 'node_modules/elanous');
    put(join(app, 'program.ts'), readFileSync(join(home(h), SRC, 'program.ts'), 'utf8')); put(join(app, 'apps/pwa/out/page.js'), 'the built screen');
    // The Bun of a server is the one its version is set to; the image of a new machine may hold an older one.
    const bun = '#!/bin/sh\necho 9.9.1\n', sum = createHash('sha256').update(bun).digest('hex');
    put(join(app, 'graphs/policies/server-bun.yaml'), `version: 9.9.1\nsha256:\n  9.9.1:\n    linux-x64: ${sum}\n    linux-arm64: ${sum}\n`); put(join(home(h), '.bun/bin/bun'), bun); chmodSync(join(home(h), '.bun/bin/bun'), 0o755);
    put(join(share, 'versions', v, 'commit'), at); symlinkSync(`versions/${v}`, join(share, 'current'));
    put(join(share, 'install.json'), JSON.stringify({ versionDir: `versions/${v}`, source: join(home(h), SRC), commit: at }, null, 2));
    put(join(home(h), SRC, 'node_modules/dep/index.js'), `modules of ${h}`);
    return { share, app, modules: join(home(h), SRC, 'node_modules/dep/index.js') };
  };
  const policy = loadSpotPolicy(), { joinBucket, joinRegion, source } = policy.providers;
  const make = (h: string, want: string) => { const r = sh('bash', ['scripts/res/spot-pack.sh', 'make', h, joinBucket, joinRegion, want, SRC, String(source.urlS), String(source.keepDays)]); return r.status === 0 ? JSON.parse(r.stdout) as { pack: string; box: string } : r.stderr.trim(); };
  const ensure = (hosts: readonly string[], want: string) => { const r = sh('bash', ['scripts/res/spot-pack.sh', 'ensure', joinBucket, joinRegion, want, SRC, String(source.urlS), String(source.keepDays), ...hosts]); return r.stdout; };
  /** The real launch step writes the boot script; the two pieces about the pack run on the worker. */
  const boot = (h: string, want: string, edit: (text: string) => string = x => x, packsRefused: string[] = []) => {
    put(join(home('hq'), 'key'), 'made-up'); put(join(home('hq'), 'key.pub'), 'ssh-ed25519 made-up');
    const offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const r = sh('bash', ['scripts/res/spot-actuator.sh', 'launch', 'spot-aws-sim', JSON.stringify({ ...offerArg(offer, policy), sshKey: join(home('hq'), 'key'), meshPeers: [], wantSha: want, sourceDir: SRC, packsRefused })]);
    assert.equal(r.status, 0, r.stderr);
    const text = readFileSync(join(universe, 'boot'), 'utf8'), cut = (from: string, to: string) => { const i = text.indexOf(from), j = text.indexOf(to, i) + to.length; assert.ok(i > 0 && j > i, from); return text.slice(i, j); };
    // The user data of a machine is limited to 16 KB, and the pack must be in before the firewall closes the bucket.
    assert.ok(Buffer.byteLength(text) < 16_384, String(Buffer.byteLength(text)));
    assert.ok(text.indexOf('wait "$PACK_JOB"') < text.indexOf('spot-egress'), 'fetched before the firewall');
    assert.ok(!r.stdout.includes('spot-source/pack-'));
    const lines = `U=$(id -un); HD=$HOME\n${cut('PACK=', 'PACK_JOB=$!\n')}wait "$PACK_JOB"\n${cut('cat > "$PACK/take"', '> "$PST"; fi\n')}`;
    const ran = sh('ssh', [h, 'bash -s'], edit(lines.replaceAll('/var/lib/elanous-pack', join(home(h), 'pack'))));
    assert.equal(ran.status, 0, ran.stderr);
    return readFileSync(join(home(h), '.elanous/spot/pack'), 'utf8').trim();
  };
  const version = (h: string, want: string, startSha?: string) => { const r = sh('bash', ['scripts/res/spot-actuator.sh', 'version', h, JSON.stringify({ wantSha: want, sourceDir: SRC, startSha })]); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { eln: string; pack: string; built: boolean; behind?: string; packRefused?: string }; };
  /** HQ's own step after the boot, over the real script. */
  const hqStep = (d: { root: string }, h: string, want: string) => catchupStep({ ...d, now: new Date(), policy, hqSha: () => want, spot: (step: string, host: string) => sh('bash', ['scripts/res/spot-actuator.sh', step, host, JSON.stringify({ wantSha: want, sourceDir: SRC })]) } as unknown as SpotDeps, h);
  /** The maker of a pack takes its time: HQ starts it and goes on. */
  const ensureLater = (hosts: readonly string[], want: string) => spawn('bash', ['scripts/res/spot-pack.sh', 'ensure', joinBucket, joinRegion, want, SRC, String(source.urlS), String(source.keepDays), ...hosts], { cwd: ROOT, env, stdio: 'ignore', detached: true });
  const unready = (h: string) => { const r = sh('bash', ['scripts/res/spot-actuator.sh', 'version', h, '{}']); assert.notEqual(r.status, 0); return r.stderr; };
  const packs = () => readdirSync(bucket).map(f => join(bucket, f));
  const count = (line: string) => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(l => l === line).length : 0;
  // The source: an older commit the images were made from, and the one HQ has.
  const origin = join(universe, 'origin'); mkdirSync(origin, { recursive: true }); sh('git', ['init', '-q', '-b', 'main', origin]);
  const land = (text: string) => { writeFileSync(join(origin, 'program.ts'), text); for (const a of [['add', '-A'], ['commit', '-qm', 'x']]) assert.equal(sh('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a]).status, 0); return sh('git', ['-C', origin, 'rev-parse', 'HEAD']).stdout.trim(); };
  return { universe, git, home, server, make, ensure, ensureLater, hqStep, unready, boot, version, packs, count, land, put, policy, 
    flag: (name: 'expired' | 'no-answer' | 'unread', on: boolean) => { if (on) writeFileSync(join(universe, `flag-${name}`), ''); else rmSync(join(universe, `flag-${name}`), { force: true }); }, };
}
const halves = (share: string) => readdirSync(join(share, 'versions')).concat(readdirSync(join(share, 'versions'), { withFileTypes: true }).filter(e => e.name.startsWith('.pack')).map(e => `half:${e.name}`)).filter(n => n.startsWith('half:'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-CATCHUP-FROM-BUNDLE', title: 'A new worker takes the version HQ has as one ready made pack; whatever is wrong with the pack, it builds as before and says why',
  async run(ctx) {
    try {
    const w = world(join(ctx.universeRoot, 'pack')), old = w.land('the older program'), hq = w.land(`the program of HQ · ${SECRETISH} is a made-up example in the source`);
    const maker = w.server('maker', hq);

    // E5 nothing that looks like a login gets into a pack: a file by its name, a text by its look. The same text in committed source is no secret.
    const login = join(w.home('maker'), SRC, 'node_modules/dep/.npmrc'); w.put(login, 'made-up');
    const page = join(maker.app, 'apps/pwa/out/page.js'), refused = [w.make('maker', hq)]; rmSync(login);
    w.put(page, SECRETISH); refused.push(w.make('maker', hq)); w.put(page, 'the built screen');
    assert.deepEqual(refused.map(r => /named like a login|text like a secret/.exec(String(r))?.[0]), ['named like a login', 'text like a secret'], JSON.stringify(refused));
    assert.deepEqual(w.packs(), []);
    // A server on another version makes none.
    w.server('behind', old); assert.match(String(w.make('behind', hq)), /its installed version is/);

    // C1 one pack for the version, once, named by its own hash; the server that made it keeps none of it.
    // A server on another Bun than the set one makes no pack.
    const bunOf = (h: string) => join(w.home(h), '.bun/bin/bun'), set = readFileSync(bunOf('maker'), 'utf8'), older = '#!/bin/sh\necho 9.9.0\n';
    w.put(bunOf('maker'), older); assert.match(String(w.make('maker', hq)), /its Bun \(9\.9\.0\) is not the one our servers are set to/); w.put(bunOf('maker'), set);
    const headers = '.cache/node-gyp/25.0.1/include/node'; for (const f of ['node_api.h', 'openssl/archs/x.h']) w.put(join(w.home('maker'), headers, f), 'a header');
    // A run of the installed program wrote its log beside it, with a link to the newest one by its whole path. That is no part of the program and stays behind.
    const logs = join(maker.app, 'log'); w.put(join(logs, 'debug-1.log'), SECRETISH); symlinkSync(join(logs, 'debug-1.log'), join(logs, 'latest'));
    assert.deepEqual([w.make('maker', hq), w.make('maker', hq)].map(r => (r as { pack: string }).pack), ['made', 'already']);
    assert.equal(w.packs().length, 1); assert.equal(w.count('upload'), 1);
    assert.ok(!existsSync(join(w.home('maker'), '.elanous/spot-pack.tar.zst')));
    const pack = w.packs()[0]!;

    // C2 with E4: the machine before it was taken back in the middle of unpacking. The worker starts clean, builds nothing, and is on HQ's version.
    const good = w.server('good', old); w.put(join(good.share, 'versions/.pack-999/half'), 'x'); w.put(bunOf('good'), older);
    // At boot its source checkout is not there yet, as on a cloud whose image has none.
    const checkout = join(w.home('good'), SRC); renameSync(checkout, `${checkout}.later`);
    assert.equal(w.boot('good', hq), `ok ${hq}`); renameSync(`${checkout}.later`, checkout);
    assert.deepEqual(w.version('good', hq), { eln: hq, pack: `ok ${hq}`, built: false });
    assert.equal(spawnSync(bunOf('good'), ['--version'], { encoding: 'utf8' }).stdout, '9.9.1\n');
    // The type check looks for this version beside the others. Without that file it takes the earlier checker, six times the memory.
    assert.equal(readFileSync(keptBun(w.home('good'), '9.9.1'), 'utf8'), set);
    assert.deepEqual([w.count('built good'), readFileSync(good.modules, 'utf8'), halves(good.share), existsSync(join(w.home('good'), 'pack/pack'))], [0, 'modules of maker', [], false]);
    assert.equal(readFileSync(join(good.share, 'current/node_modules/elanous/apps/pwa/out/page.js'), 'utf8'), 'the built screen');
    // An arm package without a ready build is compiled against Node's header files: they come with the pack, without the folder no build needs.
    assert.deepEqual(['node_api.h', 'openssl/archs/x.h'].map(f => existsSync(join(w.home('good'), headers, f))), [true, false]);
    assert.ok(!existsSync(join(good.share, 'current/node_modules/elanous/log')));
    const record = JSON.parse(readFileSync(join(good.share, 'install.json'), 'utf8')) as Record<string, string>;
    assert.deepEqual([record.commit, record.source, record.previous], [hq, join(w.home('good'), SRC), `versions/0.0.1-${old.slice(0, 12)}`]);

    // U1 each kind of wrong pack: the reason is written down, nothing half made is left, and the worker is brought to HQ's version as before.
    const fallback = (h: string, why: RegExp, prepare: () => void, restore: () => void, want = hq) => {
      const s = w.server(h, old); prepare();
      let state: string; try { state = w.boot(h, want); } finally { restore(); }
      const after = w.version(h, want);
      assert.match(state, why); assert.deepEqual([after.eln, after.built, after.pack], [want, true, state]); assert.equal(w.count(`built ${h}`), 1); assert.deepEqual(halves(s.share), []);
      ctx.recorder.event('fallback', { h, state });
    };
    const bytes = readFileSync(pack), back = () => writeFileSync(pack, bytes);
    fallback('cut', /^failed its hash is wrong$/, () => truncateSync(pack, Math.floor(bytes.length / 2)), back);             // E3
    fallback('expired', /^failed the bucket did not give it whole$/, () => w.flag('expired', true), () => w.flag('expired', false));
    fallback('no-answer', /^failed the bucket did not give it whole$/, () => w.flag('no-answer', true), () => w.flag('no-answer', false));
    fallback('unread', /^failed there is no pack for aarch64-2[.]39 yet$/, () => w.flag('unread', true), () => w.flag('unread', false));

    // E1 observe HQ's production event, not the scene recorder's own fallback event.
    // These are simulated failures, not measurements of onboarding on live spots.
    const eventRoot = { root: join(ctx.universeRoot, 'fallback-events') };
    const eventFile = join(eventRoot.root, 'spot-workers/events.jsonl');
    const fallbackEvent = async (host: string, expected: string, prepare: () => void, restore: () => void) => {
      w.server(host, old); prepare();
      try { assert.equal(w.boot(host, hq), expected); } finally { restore(); }
      const done = await w.hqStep(eventRoot, host, hq);
      assert.equal(done.status, 0, `${host}: catch-up failed: ${done.stderr}`);
      const events = existsSync(eventFile) ? readFileSync(eventFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
      const observed = events.filter(e => e.kind === 'spot-pack-taken' && e.host === host).map(e => ({ pack: e.pack, built: e.built }));
      assert.deepEqual(observed, [{ pack: expected, built: true }], `${host}: expected fallback event with reason and built: true; observed ${JSON.stringify(observed)}`);
      assert.equal(w.count(`built ${host}`), 1);
    };
    await fallbackEvent('event-missing', 'failed there is no pack for aarch64-2.39 yet', () => w.flag('unread', true), () => w.flag('unread', false));
    await fallbackEvent('event-download', 'failed the bucket did not give it whole', () => w.flag('no-answer', true), () => w.flag('no-answer', false));
    await fallbackEvent('event-hash', 'failed its hash is wrong', () => truncateSync(pack, Math.floor(bytes.length / 2)), back);

    // E1 another pack under this name: refused by its hash, never by its look. Without that check it would be installed.
    rmSync(pack); const evil = w.server('evil', hq);
    assert.deepEqual((w.make('evil', hq) as { pack: string }).pack, 'made');
    const other = w.packs()[0]!, swapped = readFileSync(other); assert.notEqual(other, pack); rmSync(other); back();
    fallback('swapped', /^failed its hash is wrong$/, () => writeFileSync(pack, swapped), back);
    w.server('open', old); writeFileSync(pack, swapped);
    assert.equal(w.boot('open', hq, text => { const t = text.replace('echo "$PS  $PACK/pack" | sha256sum -c --status', 'true'); assert.notEqual(t, text); return t; }), `ok ${hq}`); back();
    assert.equal(readFileSync(join(w.home('open'), '.elanous/spot/pack-modules/node_modules/dep/index.js'), 'utf8'), readFileSync(evil.modules, 'utf8'));

    // E2 HQ installs a newer version after the boot: a worker on the old one is not ready with it. A pack that holds another version than its name says is not taken.
    // The bucket brought this worker its source at the launch and nothing after it: it cannot reach the newer version, so it starts on the one of the launch.
    const sealed = [w.server('sealed', old), w.server('sealed-bare', old)], frozen = join(w.universe, 'frozen'); assert.equal(w.git('sealed', 'clone', '-q', '--bare', join(w.universe, 'origin'), frozen), '');
    for (const h of ['sealed', 'sealed-bare']) w.git(h, 'remote', 'set-url', 'origin', frozen);
    const newer = w.land('the next program of HQ'), late = w.server('late', old);
    assert.equal(w.boot('late', hq), `ok ${hq}`);
    assert.deepEqual([w.version('late', newer, hq), halves(late.share)], [{ eln: hq, pack: `ok ${hq}`, built: false, behind: newer.slice(0, 12) }, []]);
    // HQ went back to the older version instead: the worker follows it there.
    w.server('returned', old); assert.equal(w.boot('returned', hq), `ok ${hq}`);
    assert.deepEqual(w.version('returned', old, hq), { eln: old, pack: `ok ${hq}`, built: true });
    assert.equal(w.boot('sealed', hq), `ok ${hq}`);
    assert.deepEqual([w.version('sealed', newer, hq), readFileSync(sealed[0]!.modules, 'utf8')], [{ eln: hq, pack: `ok ${hq}`, built: false, behind: newer.slice(0, 12) }, 'modules of maker']);
    assert.deepEqual(w.version('sealed-bare', newer, hq), { eln: hq, pack: 'none', built: true, behind: newer.slice(0, 12) });
    const wrong = pack.replace(hq, newer);
    fallback('other-version', /^failed it is for another version$/, () => renameSync(pack, wrong), () => renameSync(wrong, pack), newer);

    // Another kind of machine: the pack of this one is not for it. HQ asks its fixed servers again until each kind has its own, then no more.
    const x86 = 'x86_64-2.39', ledger = join(ctx.universeRoot, 'guardian'), asks: string[] = []; mkdirSync(join(ledger, 'spot-workers'), { recursive: true });
    w.server('x86-new', old, x86); assert.equal(w.boot('x86-new', hq), `failed there is no pack for ${x86} yet`);
    let at = hq, min = 0, said = ''; const start = Date.now();
    const round = () => startSpotPacks({ root: ledger, now: new Date(start + min * 60_000), policy: w.policy, hqSha: () => at, packMakers: () => ['maker', 'x86-late', 'x86-fixed'],
      packsDone: (want: string) => said.trimEnd().endsWith(`all ${want}`), makePacks: (hosts: readonly string[], a: { wantSha?: string }) => { asks.push(a.wantSha!); said = w.ensure(hosts, a.wantSha!); } } as unknown as SpotDeps);
    w.server('x86-late', old, x86);   // it does not have the version yet, and the other one of its kind does not answer
    assert.deepEqual([round(), round()], [true, false]); assert.ok(!said.includes('all '), said);
    w.server('x86-fixed', hq, x86); min += w.policy.onboard.packRetryMin; assert.equal(round(), true); assert.match(said, new RegExp(`all ${hq}`));
    min += w.policy.onboard.packRetryMin; assert.equal(round(), false); min += w.policy.onboard.packRetryMin; assert.equal(round(), false);
    at = newer; assert.equal(round(), true); assert.deepEqual(asks, [hq, hq, newer]);
    // Until the newer version has its packs a new worker starts on the last one that has them. Not when that one is a month old, cannot be dated, or HQ went back behind it.
    const startsOn = (hqSha: string, dated: Record<string, number>) => launchSha({ root: ledger, stateRoot: ctx.universeRoot, hqSha: () => hqSha, commitAt: (sha: string) => dated[sha] ?? null } as unknown as SpotDeps);
    assert.deepEqual([startsOn(newer, { [hq]: 0, [newer]: 3600 }), startsOn(newer, { [hq]: 0, [newer]: 30 * 86_400 }), startsOn(newer, { [newer]: 3600 }), startsOn(old, { [hq]: 3600, [old]: 0 })], [hq, newer, newer, old]);
    const next = w.server('x86-next', old, x86);
    assert.equal(w.boot('x86-next', hq), `ok ${hq}`); assert.equal(w.version('x86-next', hq).built, false); assert.equal(readFileSync(next.modules, 'utf8'), 'modules of x86-fixed');

    // The modules got lost between the boot and HQ's check: it builds, and never counts as taken.
    const lost = w.server('lost', old); assert.equal(w.boot('lost', hq), `ok ${hq}`); rmSync(join(w.home('lost'), '.elanous/spot/pack-modules'), { recursive: true });
    assert.deepEqual(w.version('lost', hq), { eln: hq, pack: 'failed its modules did not get into the source checkout', built: true }); assert.equal(w.count('built lost'), 1);
    assert.ok(existsSync(lost.share));
    // A whole pack whose version does not run on the worker: back to the image's version and build there. With no such version left, build from the checkout.
    const third = 'aarch64-2.40', maimed = w.server('maimed', hq, third); w.put(join(maimed.app, '../../broken'), 'x');
    assert.equal((w.make('maimed', hq) as { pack: string }).pack, 'made');
    for (const [h, keeps] of [['stuck', true], ['stuck-alone', false]] as const) {
      const s = w.server(h, old, third); assert.equal(w.boot(h, hq), `ok ${hq}`);
      if (!keeps) rmSync(join(s.share, 'versions', `0.0.1-${old.slice(0, 12)}`), { recursive: true });
      assert.deepEqual(w.version(h, hq), { eln: hq, pack: 'failed it does not run on this machine', built: true, packRefused: third });
      assert.deepEqual([w.count(`built ${h}`), w.count(`from the checkout ${h}`), existsSync(join(s.share, 'current/broken'))], [1, keeps ? 0 : 1, false]);
    }
    // The next worker of that kind is not given the pack again; one of another kind still gets its own. A newer version starts anew.
    const d3 = { root: join(ctx.universeRoot, 'refused') }, of = (want: string) => refusedPacks(d3 as unknown as SpotDeps, want); mkdirSync(join(d3.root, 'spot-workers'), { recursive: true });
    w.server('stuck-hq', old, third); assert.equal(w.boot('stuck-hq', hq), `ok ${hq}`); assert.equal((await w.hqStep(d3, 'stuck-hq', hq)).status, 0);
    assert.deepEqual([of(hq), of(newer)], [[third], []]);
    // The broken pack was the older version's: the version HQ has now is not refused for it.
    w.server('stuck-late', old, third); assert.equal(w.boot('stuck-late', hq), `ok ${hq}`);
    writeFileSync(join(d3.root, 'spot-workers/fleet.json'), JSON.stringify({ workers: [{ host: 'stuck-late', hqSha: hq }], preemptions: [] }));
    assert.equal((await w.hqStep(d3, 'stuck-late', newer)).status, 0); assert.deepEqual([of(hq), of(newer)], [[third], []]);
    w.server('spared', old, third); assert.equal(w.boot('spared', hq, x => x, of(hq)), `failed there is no pack for ${third} yet`); assert.equal(w.version('spared', hq).built, true);
    w.server('still', old); assert.equal(w.boot('still', hq, x => x, of(hq)), `ok ${hq}`);
    // No program that runs and no version to build: the worker fails here and is never called ready.
    const bare = w.server('bare', old, third); assert.equal(w.boot('bare', hq), `ok ${hq}`); rmSync(join(bare.share, 'versions', `0.0.1-${old.slice(0, 12)}`), { recursive: true });
    assert.match(w.unready('bare'), /no version to build is given/);

    // A slow maker holds nobody up: the pack is not there yet and the worker is built the old way meanwhile.
    w.server('slow', newer, 'aarch64-2.41'); w.put(join(w.home('slow'), 'slow'), '');
    const making = w.ensureLater(['slow'], newer);
    const makingPid = making.pid;
    try {
      w.server('meanwhile', old, 'aarch64-2.41'); assert.equal(w.boot('meanwhile', newer), 'failed there is no pack for aarch64-2.41 yet');
      assert.equal(w.version('meanwhile', newer).built, true); assert.equal(making.exitCode, null);
    } finally { try { process.kill(-makingPid!); } catch { /* ended */ } }
    // The only server of a kind is reserved. It makes the pack when no page is built or tested on it, one at a time, with room on its disk. Until then the other kinds go on without it.
    const lone = 'aarch64-2.42', kept = w.home('kept'), room = (gb: number) => w.put(join(kept, 'df-says'), `Filesystem 1024-blocks Used Available\n/dev/root 1 1 ${gb * 1_048_576}\n`);
    w.server('plain', newer, x86); w.server('kept', newer, lone); room(40);
    const asked = () => w.ensure(['plain', 'reserved:kept'], newer), mine = join(kept, '.elanous/spot-pack.tar.zst'), waits = new RegExp(`^later ${lone}\nall ${newer}\n$`, 'm');
    for (const doing of ['7 40 node /x/node_modules/.bin/next build', '1 9 bun x apps/pwa/x.test.tsx', '7 9 /opt/headless_shell --headless']) {
      w.put(join(kept, 'ps-says'), `${doing}\n`); const s = asked(); assert.match(s, /builds or tests a page now/); assert.match(s, waits);
    }
    // Browsers that hold nothing up: one that has run for a day, and one of a minute ago whose starter is gone, with its helper.
    w.put(join(kept, 'ps-says'), '7 90000 /opt/chrome a leftover of yesterday\n1 40 /x/ms-playwright/chrome-headless-shell --headless\n8 40 /x/ms-playwright/chrome-headless-shell --type=renderer\n'); w.put(mine, 'the pack of another round');
    assert.match(asked(), /makes another pack/); assert.equal(readFileSync(mine, 'utf8'), 'the pack of another round'); rmSync(mine);
    room(3); assert.match(asked(), /less than 10 GB free/); room(40);
    // HQ marks the version ready for the kinds that have it, asks again for the late one, and stops when it is there.
    const own = join(ctx.universeRoot, 'reserved'); mkdirSync(join(own, 'spot-workers'), { recursive: true }); min = 0; said = ''; let rounds = 0;
    const turn = () => startSpotPacks({ root: own, now: new Date(start + min * 60_000), policy: w.policy, hqSha: () => newer, packMakers: () => ['plain', 'reserved:kept'], packsSaid: () => said,
      packsDone: (want: string) => said.trimEnd().endsWith(`all ${want}`), makePacks: () => { rounds++; said = asked(); } } as unknown as SpotDeps);
    const ledgerSays = () => JSON.parse(readFileSync(join(own, 'spot-workers/packs.json'), 'utf8')) as { ready?: string; done?: boolean };
    w.put(join(kept, 'ps-says'), '40 next build\n'); assert.deepEqual([turn(), turn(), ledgerSays().ready, ledgerSays().done], [true, false, newer, undefined]);
    w.put(join(kept, 'ps-says'), '\n'); min += w.policy.onboard.packRetryMin; assert.equal(turn(), true); assert.ok(!said.includes('later'), said);
    assert.equal(turn(), false); min += 60; assert.deepEqual([turn(), ledgerSays().done, rounds], [false, true, 2]);
    assert.ok(w.packs().some(p => p.includes(`pack-${lone}-${newer}`)) && !existsSync(mine));
    // A kind without a pack of HQ's version is named after the policy's hours, not before; one that has it never is.
    const late3 = w.policy.onboard.packLateH, lateAfter = (h: number) => latePackKinds(said, newer, new Date(Date.now() + h * 3_600_000 + 60_000), late3).map(r => `${r.kind} ${r.hours}`);
    assert.deepEqual(lateAfter(late3 - 1), []); const named = lateAfter(late3);
    assert.ok(named.includes(`${BOX} ${late3}`), said); assert.ok(!named.some(r => r.startsWith(x86) || r.startsWith(lone)), String(named));
    ctx.recorder.event('pack', { name: pack.split('/').at(-1)!.slice(0, 40) });
    return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
