import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { loadSpotPolicy, parseSpotPolicy, offerArg, rankOffers } from '../../../res-graphs/spot-workers.js';

import { spotWorld } from '../fleet/guardian-spot-workers.js';

// Synthetic cloud events at the real launch entry; no cloud executable or join credential is used.
function scene(arch: 'x64' | 'arm64', present: boolean, corrupt = false, provider = 'aws', headers = true) {
  const dir = mkdtempSync(join(tmpdir(), 'spot-node-'));
  try {
    const bin = join(dir, 'bin'); mkdirSync(bin);
    const put = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
    const p = loadSpotPolicy();
    const offer = provider === 'gcp' ? p.offers.find(o => o.provider === 'gcp')!
      : arch === 'x64' ? p.replaceOffers.find(o => o.type.startsWith('r7i.'))! : p.offers.find(o => o.type.startsWith('m7g.'))!;
    const node = structuredClone(p.providers.aws.node);
    node.target = join(dir, 'rt/bin/node'); mkdirSync(join(dir, 'rt/bin'), { recursive: true });
    const pin = node.architectures[arch];
    const nodeBody = `#!/bin/bash\nif [[ $1 == --version ]]; then echo ${pin.version}; else echo ${arch}; fi\n`;
    const top = `node-${pin.version}-linux-${arch}`;
    mkdirSync(join(dir, top, 'bin'), { recursive: true });
    writeFileSync(join(dir, top, 'bin/node'), nodeBody, { mode: 0o755 });
    mkdirSync(join(dir, top, 'include/node'), { recursive: true }); writeFileSync(join(dir, top, 'include/node/node.h'), 'headers');
    const archive = join(dir, 'archive.tar.xz');
    expect(spawnSync('tar', ['-cJf', archive, '-C', dir, top]).status).toBe(0);
    pin.sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
    if (corrupt) pin.sha256 = '0'.repeat(64);
    if (present) writeFileSync(node.target, nodeBody, { mode: 0o755 });
    if (present && headers) { mkdirSync(join(dir, 'rt/include/node'), { recursive: true }); writeFileSync(join(dir, 'rt/include/node/.version'), pin.version); }
    writeFileSync(join(dir, 'key'), 'synthetic'); writeFileSync(join(dir, 'key.pub'), 'ssh-ed25519 synthetic');
    put('eln', `echo "export ${p.providers.joinKeySecret}='synthetic'"`);
    put('aws', `case "$1 $2" in
      's3 cp') cat >/dev/null ;;
      's3 presign') echo https://example.invalid/join ;;
      'ec2 describe-images') echo ami-synthetic ;;
      'ec2 run-instances') while (( $# )); do if [[ $1 == --user-data ]]; then cp "\${2#file://}" "$CAPTURE"; fi; shift; done; echo i-synthetic ;;
      'ec2 describe-instances') echo 192.0.2.1 ;;
    esac`);
    put('gcloud', 'while (( $# )); do if [[ $1 == --metadata-from-file ]]; then cp "${2#startup-script=}" "$CAPTURE"; fi; shift; done; echo synthetic');
    put('keyless', "echo 'GCP_AUTH_MODE=legacy; GCP_KEEP_ON_LABELS=synthetic'");
    const capture = join(dir, 'boot');
    const env = { ...process.env, HOME: dir, ELANOUS_CLOUD_CLI_DIR: bin, ELANOUS_GCP_KEYLESS_ENV: join(bin, 'keyless'), CAPTURE: capture };
    const launch = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', `fixed-${provider}-sim`, JSON.stringify({
      ...offerArg(offer, p), fixed: true, market: 'on-demand', node, sshKey: join(dir, 'key'), meshPeers: [],
    })], { env, encoding: 'utf8' });
    expect(launch.status).toBe(0);
    const rendered = readFileSync(capture, 'utf8');
    expect(rendered).toContain(`node-${pin.version}-linux-${arch}.tar.xz`);
    // Execute the actual emitted Node-to-tailnet segment; all host effects are stubs or scratch paths.
    put('uname', `echo ${arch === 'x64' ? 'x86_64' : 'aarch64'}`);
    put('curl', `if [[ "$*" == *tar.xz* ]]; then echo "$*" >> "$DOWNLOADS"; cat "$ARCHIVE"; else exit 0; fi`);
    put('systemctl', 'exit 0'); put('sysctl', 'exit 0');
    put('tailscale', 'echo "$*" >> "$JOINED"');
    const boot = rendered.slice(rendered.indexOf('# BEGIN spot-node')).replaceAll('/root/.ts.key', join(dir, 'ts.key'))
      .replaceAll('/etc/sysctl.d/60-elanous-sim-userns.conf', join(dir, 'sysctl'))
      .replaceAll('/var/lib/tailscale/tailscaled.state', join(dir, 'tailscaled.state'));
    const result = spawnSync('bash', ['-c', boot], { encoding: 'utf8', env: {
      ...env, PATH: `${bin}:/usr/bin:/bin`, ARCHIVE: archive, DOWNLOADS: join(dir, 'downloads'), JOINED: join(dir, 'joined'), HN: 'synthetic', ENVF: join(dir, 'environment'),
    } });
    const read = (name: string) => { try { return readFileSync(join(dir, name), 'utf8'); } catch { return ''; } };
    return { status: result.status, stderr: result.stderr, downloads: read('downloads'), joined: read('joined'), header: read('rt/include/node/node.h'), environment: read('environment').replaceAll(dir, ''), pin };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

for (const arch of ['x64', 'arm64'] as const) for (const present of [true, false]) {
  test(`${arch}: golden node ${present ? 'reused' : 'missing → verified download'} reaches tailnet`, () => {
    const r = scene(arch, present);
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.joined).toContain('up --reset');
    if (present) expect(r.downloads).toBe('');
    else expect(r.downloads).toContain(`node-${r.pin.version}-linux-${arch}.tar.xz`);
  });
}
// node-gyp otherwise fetches headers from nodejs.org, which the spot firewall closes: node-pty then fails to build (canary 12-22).
test('native builds find the node headers locally, also when the image only had the binary', () => {
  for (const present of [false, true]) {
    const r = scene('arm64', present, false, 'aws', false);
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.header).toBe('headers');
    expect(r.environment).toBe('npm_config_nodedir=/rt\n');
  }
});
test('checksum mismatch stops before tailnet', () => {
  const r = scene('x64', false, true);
  expect(r.status).toBe(1); expect(r.joined).toBe('');
});
test('GCP startup-script uses the same verified x64 boot', () => {
  const r = scene('x64', false, false, 'gcp');
  expect(r.status).toBe(0); expect(r.joined).toContain('up --reset');
});
test('supply ranking admits all x86 families when ARM quotes are unavailable', () => {
  const p = loadSpotPolicy();
  const offers = p.offers.filter(o => /^(r7i|m7i|c7i)\./.test(o.type));
  expect(new Set(offers.map(o => o.type.split('.')[0])).size).toBe(3);
  const ranked = rankOffers(p, { prices: Object.fromEntries(offers.map(o => [o.id, 0.1])),
    onDemand: Object.fromEntries(offers.map(o => [o.type, 1])), hold: null, spentUsd: 0 });
  expect(ranked.usable.map(x => x.offer.id).sort()).toEqual(offers.map(o => o.id).sort());
  expect(offers.every(o => o.imageFamily === p.replaceOffers.find(r => r.type.startsWith('r7i.'))!.imageFamily)).toBe(true);
});
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd): n/a; no process lifecycle changes.

test('ARM stockouts traverse the real supply graph into an x86 offer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-stock-'));
  const p = loadSpotPolicy();
  const offers = p.offers.filter(o => o.provider === 'aws' && o.market === 'spot');
  const x86 = offers.filter(o => /^(r7i|m7i|c7i)\./.test(o.type));
  const arm = offers.filter(o => !x86.includes(o));
  const w = spotWorld(dir, { offerIds: offers.map(o => o.id),
    stock: Object.fromEntries(arm.map(o => [o.id, 'nostock' as const])),
    scores: Object.fromEntries(offers.map(o => [o.id, x86.includes(o) ? 1 : 10])),
  });
  try {
    w.setPressure(true);
    const d = w.deps();
    d.ratesTsv = () => offers.map(o => `vm\t${o.type}\t${o.region}\tlinux\t1`).join('\n');
    await w.walk('guardian-spot-workers', d);
    expect(w.fleet().workers.some(r => r.why?.startsWith('stock miss:'))).toBe(true);
    expect(w.fleet().workers.some(r => r.state === 'ready' && x86.some(o => o.id === r.offerId))).toBe(true);
  } finally { w.restoreEnv(); rmSync(dir, { recursive: true, force: true }); }
});

test('policy rejects mismatched architecture URLs and malformed checksums', () => {
  const yaml = readFileSync('graphs/policies/guardian-spot-workers.yaml', 'utf8');
  const pins = loadSpotPolicy().providers.aws.node.architectures;
  for (const arch of ['x64', 'arm64'] as const) {
    expect(() => parseSpotPolicy(yaml.replace(pins[arch].url, pins[arch === 'x64' ? 'arm64' : 'x64'].url))).toThrow('pin');
    expect(() => parseSpotPolicy(yaml.replace(pins[arch].sha256, 'invalid'))).toThrow('pin');
  }
});
