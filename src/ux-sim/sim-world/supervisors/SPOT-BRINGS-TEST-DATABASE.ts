// SPOT-BRINGS-TEST-DATABASE — a new rented server takes the PostgreSQL image for database tests out of HQ's private bucket at its start, before its
// firewall closes; whatever is wrong with it, the server starts all the same and the reason is written down.
// Real: spot-test-database.sh, the launch step of spot-actuator.sh, and the boot lines it writes. Synthetic: the bucket (a folder), the cloud, docker, crane.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadTestDatabasePolicy } from '../../../kit/test-database/index.js';
import { loadSpotPolicy, offerArg } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'SPOT-BRINGS-TEST-DATABASE', ROOT = resolve(import.meta.dir, '../../../..');
const digestOf = (image: string): string => image.split('@')[1]!;

function world(root: string) {
  const bin = join(root, 'bin'), bucket = join(root, 'bucket/spot-source'), home = join(root, 'server'), boot = join(root, 'boot'), log = join(root, 'log'), policy = loadSpotPolicy(), images = loadTestDatabasePolicy().images;
  for (const d of [bin, bucket, join(root, 'hq')]) mkdirSync(d, { recursive: true });
  const says = (name: string, on = true) => { if (on) writeFileSync(join(root, name), ''); else rmSync(join(root, name), { force: true }); };
  const tool = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  tool('aws', `B=${root}/bucket; case "$1 $2" in
's3 cp') [[ $3 == - ]] && { cat > /dev/null; exit; }; cp "$3" "$B/\${4#s3://*/}"; echo upload >> ${log} ;; 's3 rm') exit 0 ;;
's3 presign') [[ ! -e ${root}/expired ]] || B=/nowhere; echo "file://$B/\${3#s3://*/}?$([[ ! -e ${root}/long || $3 != *test-database* ]] || printf 'x%.0s' {1..9000})" ;;
's3api list-objects-v2') [[ ! -e ${root}/unread ]] || exit 1; cd "$B" && ls spot-source/test-database-* 2>/dev/null; exit 0 ;;
'ec2 describe-images') echo ami-made-up ;; 'ec2 describe-instances') echo 192.0.2.1 ;;
'ec2 run-instances') while (( $# )); do [[ $1 == --user-data ]] && cp "\${2#file://}" ${boot}; shift; done; echo i-made-up ;; esac`);
  tool('crane', `[[ ! -e ${root}/no-registry ]] || exit 1; echo "$3" >> ${log}; mkdir -p "$4"; echo "\${3#*@}" > "$4/image"`);
  tool('curl', '[[ " $* " == *file://* ]] || exit 28; a=(); for x in "$@"; do a+=("${x%%\\?*}"); done; exec /usr/bin/curl "${a[@]}"');
  tool('sha256sum', 'read -r sum file; got=$(shasum -a 256 "$file"); [ "${got%% *}" = "$sum" ]');
  tool('uname', 'echo "${BOX:-Linux}"'); tool('chown', 'exit 0'); tool('install', 'mkdir -p "${@: -1}"');
  tool('eln', `echo "export ${policy.providers.joinKeySecret}='made-up'"`);
  tool('docker', `[[ ! -e ${root}/no-docker ]] || exit 1; case "$1 $2" in 'load -i') tar -xOf "$3" ./image > ${root}/loaded ;; 'image inspect') [[ ! -e ${root}/renames ]] || { echo sha256:other; exit; }; cat ${root}/loaded ;; esac`);
  const env = { NODE_ENV: 'test' as const, PATH: `${bin}:${process.env.PATH}`, HOME: join(root, 'hq'), TMPDIR: root, ELANOUS_CLOUD_CLI_DIR: bin, LANG: 'C' };
  const run = (args: string[], more: Record<string, string> = {}) => spawnSync('bash', args, { cwd: ROOT, encoding: 'utf8', env: { ...env, ...more } });
  const { joinBucket, joinRegion } = policy.providers;
  writeFileSync(join(root, 'key'), 'made-up'); writeFileSync(join(root, 'key.pub'), 'ssh-ed25519 made-up');
  return { root, bucket, images, says,
    put: () => run(['scripts/res/spot-test-database.sh', 'put', joinBucket, joinRegion]),
    lines: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
    /** The real launch; the start file of the machine is what the cloud was given. */
    launch: (): { text: string; said: string } => {
      const offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
      const r = run(['scripts/res/spot-actuator.sh', 'launch', 'spot-aws-sim', JSON.stringify({ ...offerArg(offer, policy), sshKey: join(root, 'key'), meshPeers: [] })]);
      assert.equal(r.status, 0, r.stderr); assert.ok(!r.stdout.includes('test-database-'), 'a signed address was shown');
      return { text: readFileSync(boot, 'utf8'), said: r.stderr };
    },
    /** The piece about the image, run as the new server runs it. */
    start: (text: string, box: 'x86_64' | 'aarch64'): string => {
      for (const old of [home, join(root, 'loaded')]) rmSync(old, { recursive: true, force: true });
      mkdirSync(join(home, '.elanous/spot'), { recursive: true });
      const piece = /^# BEGIN test-database\n[\s\S]+?^# END test-database\n/mu.exec(text)?.[0]; assert.ok(piece, 'the start file has no piece about the image');
      const r = run(['-c', `U=sim; HD=${home}\n${piece.replace('/var/lib/elanous-test-database', join(root, 'taken'))}wait "$TDB_JOB"; echo started`], { BOX: box });
      assert.equal(r.stdout.trim(), 'started', r.stderr); assert.ok(!existsSync(join(root, 'taken')), 'the download stays on the disk');
      return readFileSync(join(home, '.elanous/spot/test-database'), 'utf8').trim();
    } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'A new rented server brings the PostgreSQL image for database tests; without it, or with a wrong one, it starts all the same and says why',
  async run(ctx) {
    const w = world(join(ctx.universeRoot, 'test-database')), none = w.launch();
    assert.ok(!none.text.includes('BEGIN test-database'), 'nothing in the bucket: no lines for it'); assert.equal(none.said, '');

    // HQ puts each image there once; a registry that does not answer leaves nothing half done.
    w.says('no-registry'); assert.notEqual(w.put().status, 0); assert.deepEqual(readdirSync(w.bucket), []); w.says('no-registry', false);
    assert.equal(w.put().status, 0); assert.equal(w.put().status, 0);
    assert.deepEqual(w.lines(), [w.images.x64, 'upload', w.images.arm64, 'upload']); assert.equal(readdirSync(w.bucket).length, 2);

    // Each kind of machine takes its own, by the same digest the tests ask for, before the firewall closes the bucket.
    const { text } = w.launch(), waits = text.indexOf('wait "$TDB_JOB"');
    assert.ok(text.indexOf('# END test-database') < waits && waits < text.indexOf('spot-egress'), 'it must be in before the firewall');
    const ready = [w.start(text, 'x86_64'), w.start(text, 'aarch64')];
    ctx.recorder.event('ready', { ready }); assert.deepEqual(ready, [`ready ${digestOf(w.images.x64)}`, `ready ${digestOf(w.images.arm64)}`]);

    // Whatever is wrong: the server starts, nothing of it is used, and the reason is there to read.
    const why: Record<string, string> = {};
    for (const [flag, reason] of [['expired', 'failed the bucket did not give it whole'], ['no-docker', 'failed docker did not take it'], ['renames', 'failed docker names another digest']] as const) {
      w.says(flag); why[flag] = w.start(w.launch().text, 'x86_64'); w.says(flag, false); assert.equal(why[flag], reason);
    }
    const file = join(w.bucket, readdirSync(w.bucket).find(f => f.includes(digestOf(w.images.x64).slice(7)))!), whole = readFileSync(file);
    writeFileSync(file, 'something else'); why.changed = w.start(text, 'x86_64'); writeFileSync(file, whole);
    assert.equal(why.changed, 'failed its hash is wrong'); assert.ok(!existsSync(join(w.root, 'loaded')), 'a changed file must not reach docker');
    w.says('unread'); assert.ok(!w.launch().text.includes('BEGIN test-database')); w.says('unread', false);

    // A start file that would be too long for the cloud loses this piece and nothing else.
    w.says('long'); const long = w.launch(); w.says('long', false);
    assert.ok(!long.text.includes('BEGIN test-database') && Buffer.byteLength(long.text) < 16_384, `the start file has ${Buffer.byteLength(long.text)} bytes`); assert.match(long.said, /no image for database tests/);
    assert.equal(long.text.replace(/^U=.*$/mu, '').length, none.text.replace(/^U=.*$/mu, '').length);
    ctx.recorder.event('starts-anyway', { why });
    return { ok: true };
  },
}];
