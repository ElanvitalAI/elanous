// SPOT-BOOT-NO-APT-WAIT: Ubuntu's own upgrade may hold the package lock while a spot boots, and the spot firewall closes the package server
// (port 80) once the spot joins. The real launch door writes the boot script. Its part before the node install runs here against a made-up
// upgrade process, then the real catch-up door runs behind the firewall that the same script describes.
import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSpotPolicy, offerArg, spotAptPackages } from '../../../res-graphs/spot-workers.js';

const ACTUATOR = 'scripts/res/spot-actuator.sh';
function world(market: 'spot' | 'on-demand', upgrade: 'none' | 'polite' | 'stuck') {
  const dir = mkdtempSync(join(tmpdir(), 'spot-boot-')), at = (name: string) => join(dir, name), bin = at('bin'); mkdirSync(bin);
  const text = (name: string) => existsSync(at(name)) ? readFileSync(at(name), 'utf8') : '';
  const put = (name: string, body = 'exit 0') => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const p = loadSpotPolicy(), offer = p.offers.find(o => o.provider === 'aws')!, host = `${market === 'spot' ? 'spot' : 'fixed'}-aws-sim`;
  const env = { ...process.env, HOME: dir, ELANOUS_CLOUD_CLI_DIR: bin, PATH: `${bin}:${process.env.PATH}` };
  const door = (step: string, arg: object) => spawnSync('bash', [ACTUATOR, step, host, JSON.stringify(arg)], { encoding: 'utf8', env });
  let holder: ReturnType<typeof spawn> | undefined;
  try {
    writeFileSync(at('key'), 'made-up'); writeFileSync(at('key.pub'), 'ssh-ed25519 made-up');
    put('eln', `[[ $1 == --version ]] && { echo ${'a'.repeat(40)}; exit; }; echo "export ${p.providers.joinKeySecret}='made-up'"`);
    put('aws', `case "$1 $2" in 's3 cp') cat >/dev/null ;; 's3 presign') echo https://example.invalid/join ;; 'ec2 describe-images') echo ami-made-up ;;
'ec2 run-instances') while (( $# )); do [[ $1 == --user-data ]] && cp "\${2#file://}" "${at('boot')}"; shift; done; echo i-made-up ;; 'ec2 describe-instances') echo 192.0.2.1 ;; esac`);
    const launch = door('launch', { ...offerArg(offer, p), market, ...(market === 'spot' ? {} : { fixed: true }), sshKey: at('key'), meshPeers: [] });
    if (!existsSync(at('boot'))) throw new Error(`launch wrote no boot script: rc ${launch.status} ${launch.stderr.slice(-300)}`);
    const script = text('boot'), end = script.indexOf('# BEGIN spot-node'); expect(end).toBeGreaterThan(0);

    for (const name of ['hostnamectl', 'install', 'chown', 'chmod', 'sleep']) put(name);
    put('getent', `echo "u:x:1:1::${dir}:/bin/bash"`);
    put('ssh', 'while [[ $1 == -* ]]; do shift 2; done; shift; exec bash -c "$*"');
    put('unshare'); put('sudo', '[[ $1 != -n ]] || shift; exec "$@"');
    put('systemctl', `echo "$*" >> "${at('units')}"; case "$*" in *show*upgrade.service) [[ -e ${at('lock')} ]] && echo activating || echo inactive ;; *show*) echo inactive ;; esac`);
    // Packages are asked for as name=version (12-25): the made-up package database says which version is there, and only that one is new enough.
    put('dpkg-query', `v=$(sed -n "s/^\${!#}=//p" "${at('installed')}" 2>/dev/null | head -1); [[ -n $v ]] && printf 'installed %s' "$v"`);
    put('dpkg', '[[ $1 == --compare-versions && $2 == "$4" ]]');
    put('apt-get', `[[ " $* " == *' install '* ]] || exit 0
[[ ! -e "${at('lock')}" ]] || { echo 'E: Unable to acquire the dpkg frontend lock' >&2; exit 100; }
[[ ! -e "${at('port80-closed')}" ]] || { echo 'E: Unable to fetch some archives' >&2; exit 100; }
seen=; for a in "$@"; do [[ -z $seen || $a == -* ]] || echo "$a" >> "${at('installed')}"; [[ $a != install ]] || seen=1; done`);
    mkdirSync(at('.ssh')); writeFileSync(at('.ssh/authorized_keys'), ''); mkdirSync(at('.elanous/spot'), { recursive: true });
    if (upgrade !== 'none') {
      writeFileSync(at('lock'), '');
      holder = spawn('bash', ['-c', `trap '${upgrade === 'polite' ? `rm "${at('lock')}"; echo stopped > "${at('asked')}"; exit 0` : ':'}' TERM; while :; do /bin/sleep 0.05; done`], { stdio: 'ignore' });
      writeFileSync(at('upgrade.pid'), String(holder.pid)); spawnSync('sleep', ['0.3']);   // let it set its trap
    }
    spawnSync('bash', ['-c', script.slice(0, end).replaceAll('/run/unattended-upgrades.pid', at('upgrade.pid'))], { encoding: 'utf8', env: { ...env, PATH: `${bin}:/usr/bin:/bin` } });
    expect(text('.ssh/authorized_keys')).toContain('ssh-ed25519 made-up');   // the part ran to its end
    const alive = holder?.exitCode === null && holder.signalCode === null;

    // What the script lets out to other machines after this part. Ubuntu's package server is asked on port 80.
    const ports = [...script.slice(end).matchAll(/ip daddr \{ \$ips \} tcp dport (\S+) accept/g)].map(m => m[1]);
    if (market === 'spot') { expect(ports).toEqual(['443']); expect(script.slice(end)).toContain('policy drop'); writeFileSync(at('port80-closed'), ''); }
    const wanted = offerArg(offer, p).aptPackages as string[];
    const catchup = door('version', { aptPackages: spotAptPackages(p.providers.aptPackages) });
    return { wanted, installed: text('installed').split('\n').filter(Boolean), units: text('units'), asked: text('asked'), alive, catchup };
  } finally { holder?.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); }
}

test('a quiet boot installs every package before the firewall, and catch-up passes behind it', () => {
  const r = world('spot', 'none');
  expect(r.wanted.map(p => p.split('=')[0])).toContain('gh'); expect(r.installed).toEqual(r.wanted);
  expect(r.units).toStartWith('mask --now apt-daily.timer apt-daily-upgrade.timer\n');
  expect(r.catchup.stderr).toBe(''); expect(r.catchup.status).toBe(0);
});

test('an upgrade that holds the lock is asked to stop, and the boot then installs everything', () => {
  const r = world('spot', 'polite');
  expect(r.asked).toBe('stopped\n'); expect(r.installed).toEqual(r.wanted); expect(r.catchup.status).toBe(0);
});

test('an upgrade that never stops is not killed; catch-up fails at once with the names and the reason', () => {
  const r = world('spot', 'stuck');
  expect(r.alive).toBe(true); expect(r.installed).toEqual([]); expect(r.catchup.status).toBe(1);
  for (const word of ['spot-packages missing', ...r.wanted, 'dpkg frontend lock']) expect(r.catchup.stderr).toContain(word);
});

test('a server we keep installs the same packages and keeps its daily upgrade', () => {
  const r = world('on-demand', 'none');
  expect(r.installed).toEqual(r.wanted); expect(r.units).toBe('');
});
