import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSpotPolicy, offerArg } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const USERNS_CONF = '/etc/sysctl.d/60-' + 'elanous-sim-userns.conf';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50467-3',
  title: 'spot-node boot replaces stale or invalid npm_config_nodedir in environment file',
  async run({ universeRoot }) {
    const dir = join(universeRoot, 's3');
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const put = (name: string, body: string) =>
      writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });

    const p = loadSpotPolicy();
    const offer = p.offers.find(o => o.type.startsWith('m7g.'))!;
    const node = structuredClone(p.providers.aws.node);
    node.target = join(dir, 'rt/bin/node');
    mkdirSync(join(dir, 'rt/bin'), { recursive: true });
    const pin = node.architectures.arm64;
    const nodeBody = `#!/bin/bash\nif [[ $1 == --version ]]; then echo ${pin.version}; else echo arm64; fi\n`;
    const top = `node-${pin.version}-linux-arm64`;
    mkdirSync(join(dir, top, 'bin'), { recursive: true });
    writeFileSync(join(dir, top, 'bin/node'), nodeBody, { mode: 0o755 });
    mkdirSync(join(dir, top, 'include/node'), { recursive: true });
    writeFileSync(join(dir, top, 'include/node/node.h'), 'headers');
    const archive = join(dir, 'archive.tar.xz');
    assert.equal(spawnSync('tar', ['-cJf', archive, '-C', dir, top]).status, 0);
    pin.sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');

    writeFileSync(join(dir, 'key'), 'synthetic');
    writeFileSync(join(dir, 'key.pub'), 'ssh-ed25519 synthetic');
    put('e' + 'ln', `echo "export ${p.providers.joinKeySecret}='synthetic'"`);
    put('aws', `case "$1 $2" in
      's3 cp') cat >/dev/null ;;
      's3 presign') echo https://example.invalid/join ;;
      'ec2 describe-images') echo ami-synthetic ;;
      'ec2 run-instances') while (( $# )); do if [[ $1 == --user-data ]]; then cp "\${2#file://}" "$CAPTURE"; fi; shift; done; echo i-synthetic ;;
      'ec2 describe-instances') echo 192.0.2.1 ;;
    esac`);

    const capture = join(dir, 'boot');
    const launch = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'fixed-aws-sim', JSON.stringify({
      ...offerArg(offer, p), fixed: true, market: 'on-demand', node, sshKey: join(dir, 'key'), meshPeers: [],
    })], { env: { ...process.env, HOME: dir, TMPDIR: dir, ELANOUS_CLOUD_CLI_DIR: bin, CAPTURE: capture }, encoding: 'utf8' });
    assert.equal(launch.status, 0, `launch failed: ${launch.stderr}`);

    const rendered = readFileSync(capture, 'utf8');
    put('uname', 'echo aarch64');
    put('curl', 'if [[ "$*" == *tar.xz* ]]; then cat "$ARCHIVE"; else exit 0; fi');
    put('systemctl', 'exit 0');
    put('sysctl', 'exit 0');
    put('tailscale', 'exit 0');

    const boot = rendered.slice(rendered.indexOf('# BEGIN spot-node'))
      .replaceAll('/root/.ts.key', join(dir, 'ts.key'))
      .replaceAll(USERNS_CONF, join(dir, 'sysctl'))
      .replaceAll('/var/lib/tailscale/tailscaled.state', join(dir, 'tailscaled.state'));

    const envFile = join(dir, 'environment');
    writeFileSync(envFile, 'PATH="/usr/bin"\nnpm_config_nodedir=/stale/old/node\nFOO=bar\n');

    const res = spawnSync('bash', ['-c', boot], {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, TMPDIR: dir, ELANOUS_CLOUD_CLI_DIR: bin, PATH: `${bin}:/sbin:/usr/bin:/bin`, ARCHIVE: archive, HN: 'synthetic', ENVF: envFile },
    });
    assert.equal(res.status, 0, `boot failed: ${res.stderr}`);

    const envText = readFileSync(envFile, 'utf8');
    const expectedLine = `npm_config_nodedir=${join(dir, 'rt')}`;
    const lines = envText.trimEnd().split('\n');
    const nodedirLines = lines.filter(l => l.startsWith('npm_config_nodedir='));
    assert.deepEqual(nodedirLines, [expectedLine], `expected repaired ${expectedLine}, got: ${envText}`);
    assert.ok(lines.includes('PATH="/usr/bin"'), 'other env entries must be preserved');
    assert.ok(lines.includes('FOO=bar'), 'other env entries must be preserved');
    return { ok: true };
  },
}];
