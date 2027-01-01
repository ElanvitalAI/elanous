import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadSpotPolicy, offerArg } from '../../../res-graphs/spot-workers.js';
import { judgeReadiness, parseReadinessPolicy, readinessPolicyPath } from '../../../kit/host-readiness/index.js';
import { parseReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import type { SimWorldScenario } from '../types.js';

export function hasPinnedPackages(packages: readonly string[], installed: readonly string[]): boolean {
  return packages.every(pkg => installed.some(spec => {
    const eq = spec.indexOf('=');
    return eq > 0 && spec.slice(0, eq) === pkg && /^[0-9][a-zA-Z0-9.+:~-]*$/.test(spec.slice(eq + 1));
  }));
}

// Run the shipped launch door with a local cloud boundary. Only replay the Node step, never guest administration.
export function spotNodeProof(root: string) {
  const home = mkdtempSync(join(root, 'spot-node-'));
  try {
    const p = loadSpotPolicy(), aws = p.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const key = join(home, 'key'), host = 'spot-sim-node';
    writeFileSync(key, 'fixture'); writeFileSync(key + '.pub', 'fixture');
    const stub = (name: string, body: string) => writeFileSync(join(home, name), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
    stub('eln', `echo "export $4='fixture'"`);
    // The launch also fetches a DERP map; use its offline fallback, not the live network.
    stub('curl', 'exit 1');
    stub('aws', `case "$2" in
      cp) cat >/dev/null ;;
      presign) echo fixture ;;
      describe-images) echo ami-fixture ;;
      run-instances) for arg in "$@"; do case "$arg" in file://*) cp "\${arg#file://}" "$HOME/boot";; esac; done; echo i-fixture ;;
    esac`);
    const env = { NODE_ENV: 'test' as const, HOME: home, TMPDIR: home, ELANOUS_CLOUD_CLI_DIR: home, PATH: home + ':' + process.env.PATH }; // NODE_ENV: tsconfig.pwa-env.json requires it on ProcessEnv
    const arg = { ...offerArg(aws, p), sshKey: key, meshPeers: [] };
    const launch = spawnSync('bash', [resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh'), 'launch', host, JSON.stringify(arg)], { env, encoding: 'utf8' });
    if (launch.status !== 0) throw Error(launch.stderr || launch.stdout);
    const boot = readFileSync(join(home, 'boot'), 'utf8').split('tailscale up')[0]!;
    const step = boot.split('# BEGIN spot-node\n')[1]?.split('# END spot-node')[0];
    if (!step) throw Error('AWS user-data missing Node before tailnet join');
    const pin = { ...p.providers.aws.node, ...p.providers.aws.node.architectures.arm64 };
    stub('uname', 'echo aarch64');
    const apt = boot.split('# BEGIN spot-node')[0]!.match(/^PK=(.*)$[^]*install -y --allow-downgrades -qq \$PK /m)?.[1]?.replaceAll('\\ ', ' ').split(' ') ?? [];
    // SPOT-PREP-TOOLS-PINNED (#56186) pins PK entries as name=version.
    if (!hasPinnedPackages(pin.apt, apt)) throw Error('missing Node dependencies before install');
    if (!step.includes(pin.target) || !step.includes(pin.url) || !step.includes(pin.sha256)) throw Error('missing policy pin');
    const member = `node-${pin.version}-linux-arm64/bin`;
    const bin = join(home, member);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'node'), `#!/bin/sh\nif [ "$1" = --version ]; then echo ${pin.version}; else echo arm64; fi\n`, { mode: 0o755 });
    const headers = `node-${pin.version}-linux-arm64/include/node`;
    mkdirSync(join(home, headers), { recursive: true });
    writeFileSync(join(home, headers, 'fixture.h'), 'fixture');
    const tar = spawnSync('tar', ['-cJf', 'fixture.tar.xz', join(member, 'node'), headers], { cwd: home });
    if (tar.status !== 0) throw Error(tar.stderr.toString());
    const digest = createHash('sha256').update(readFileSync(join(home, 'fixture.tar.xz'))).digest('hex');
    stub('curl', 'cat "$HOME/fixture.tar.xz"');
    const target = join(home, 'installed/bin/node');
    mkdirSync(join(home, 'installed/bin'), { recursive: true });
    const replay = (hash: string) => spawnSync('bash', ['-c', step.replaceAll(pin.target, '"$HOME/installed/bin/node"').replace(pin.sha256, hash) + '\necho joined'], { env: { ...env, ENVF: join(home, 'environment') }, encoding: 'utf8' });
    const rejected = replay(pin.sha256).status !== 0 && spawnSync(target).status !== 0;
    const installed = replay(digest);
    if (installed.status !== 0) throw Error(installed.stderr);
    const version = spawnSync(target, ['--version'], { encoding: 'utf8' }).stdout.trim();
    const broken = `#!/bin/sh\nif [ "$1" = --version ]; then echo ${pin.version}; exit 7; else echo arm64; fi\n`;
    writeFileSync(target, broken, { mode: 0o755 });
    const existing = replay(digest);
    const existingRejected = existing.status !== 0 && !existing.stdout.includes('joined');
    rmSync(target);
    writeFileSync(join(bin, 'node'), broken, { mode: 0o755 });
    const badTar = spawnSync('tar', ['-cJf', 'fixture.tar.xz', join(member, 'node'), headers], { cwd: home });
    if (badTar.status !== 0) throw Error(badTar.stderr.toString());
    const badDigest = createHash('sha256').update(readFileSync(join(home, 'fixture.tar.xz'))).digest('hex');
    const extracted = replay(badDigest);
    const extractedRejected = extracted.status !== 0 && !extracted.stdout.includes('joined');
    // This simulated host must be judged against the checkout, not the worker's live rollout or overrides.
    const { policy, errors: policyErrors } = parseReadinessPolicy(readFileSync(readinessPolicyPath(), 'utf8'));
    const { contract, errors: contractErrors } = parseReadinessContract(readFileSync(readinessContractPath(), 'utf8'));
    if (!policy || !contract) throw Error([...policyErrors, ...contractErrors].join('; '));
    const admitted = (node: string) => {
      // GATE-MIRROR-MAIN-IS-FRESH: the mirror also says which main it holds and since when.
      const readiness = judgeReadiness({ gate_runtime: 'ok', gate_role: 'ok', gate_mirror: 'ok', gate_mirror_main: 'a'.repeat(40), gate_mirror_main_epoch: '100', gate_mirror_now: '110', pty_spawn: 'ok',
        data_disk: 'ok', unheld: 'ok', tailnet_name: 'ok', root_free_kb: String(policy.minFreeGb * 1048576), node, bun: 'ok', git: 'ok', tailnet: 'ok', native: 'ok', epoch: '0', repo: home, modules: home,
        disk_free_kb: String(policy.minFreeGb * 1048576), mem_total_kb: String(policy.minTotalGb * 1048576) }, policy, 0, undefined, { hqVersion: '0.0.0', maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS });
      return eligibility({ host, roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 0, ncpu: null,
        diskFreeMb: null, note: null, source: 'ledger', preemptible: true, state: 'active', registryHealth: 'ready',
        readiness: { ...readiness, at: new Date(0).toISOString() } }, 'pregate', undefined, { policy, done: null, contract }, 0).ok;
    };
    return { rejected, missing: admitted(''), installed: version === pin.version && admitted(version), existingRejected, extractedRejected };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-IMAGE-NO-NODE-PROOF', title: 'AWS boot verifies Node before join and pregate excludes a missing runtime',
  async run(ctx) {
    const r = spotNodeProof(ctx.universeRoot);
    ctx.recorder.event('spot.node', r);
    return r.rejected && !r.missing && r.installed && r.existingRejected && r.extractedRejected ? { ok: true } : { ok: false, diff: JSON.stringify(r) };
  },
}];
