// GOAL-SPOT-STUCK-VERSIONS-UNKNOWN-178845-PROOF — replay the two fixed-golden failures through the real versions actuator.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const ACTUATOR = 'scripts/res/spot-actuator.sh';
const PINNED = ['bubblewrap=0.9.0-1ubuntu0.3', 'gh=2.45.0-1ubuntu0.3'];
const APT_ERROR = 'E: Packages were downgraded and -y was used without --allow-downgrades.';
const HOSTS = ['spot-aws-12260229-8eef9171', 'spot-aws-12260257-dd63043c'];
const offer = JSON.stringify({
  provider: 'aws', market: 'spot', region: 'ap-northeast-2', zone: 'ap-northeast-2a', type: 'r7i.4xlarge',
  user: 'ubuntu', transport: 'tailnet', aptPackages: PINNED, repoDir: '', nativePackages: [],
});

function fakeSsh(bin: string) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'ssh'), `#!/usr/bin/env bash
cmd=""
for arg in "$@"; do cmd="$arg"; done
case "$cmd" in
  *packages-missing*) printf '%s\\n' 'pack: none' ;;
  *'eln --version'*) printf '%s\\n' 'eln 0.4.29 deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' ;;
  *apt-get*install*)
    [[ "$cmd" == *--allow-downgrades* ]] || { printf '%s\\n' '${APT_ERROR}' >&2; exit 1; } ;;
esac
exit 0
`);
  chmodSync(join(bin, 'ssh'), 0o755);
}

function runVersions(script: string, root: string, host: string): { ok: boolean; output: string } {
  try {
    const output = execFileSync('bash', [script, 'version', host, offer], {
      cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_CLOUD_CLI_DIR: join(root, 'fake-bin'), PATH: `${join(root, 'fake-bin')}:${process.env.PATH ?? ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return { ok: false, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-STUCK-VERSIONS-UNKNOWN-178845-PROOF',
  title: 'Pinned spot packages downgrade safely during versions preparation',
  async run(ctx) {
    fakeSsh(join(ctx.universeRoot, 'fake-bin'));
    const source = join(ctx.universeRoot, 'spot-actuator.sh');
    writeFileSync(source, ctx.readProduct(ACTUATOR), { mode: 0o755 });
    for (const host of HOSTS) {
      const fixed = runVersions(source, ctx.universeRoot, host);
      assert.equal(fixed.ok, true, fixed.output);
      assert.match(fixed.output, /\"eln\":\"eln 0\.4\.29 deadbeef/);
    }
    assert.match(ctx.readProduct(ACTUATOR), /install -y --allow-downgrades -qq \$PK/);
    assert.match(ctx.readProduct(ACTUATOR), /install -y --allow-downgrades -qq \$pk/);
    ctx.recorder.event('versions-repaired', { hosts: HOSTS, packages: PINNED, result: 'passed' });

    const old = join(ctx.universeRoot, 'spot-actuator-before-repair.sh');
    const before = ctx.readProduct(ACTUATOR).replaceAll('install -y --allow-downgrades -qq', 'install -y -qq');
    writeFileSync(old, before, { mode: 0o755 });
    for (const host of HOSTS) {
      const broken = runVersions(old, ctx.universeRoot, host);
      assert.equal(broken.ok, false);
      assert.match(broken.output, new RegExp(APT_ERROR.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')));
    }
    ctx.recorder.event('versions-before-repair', { hosts: HOSTS, packages: PINNED, result: 'failed', error: APT_ERROR });
    return { ok: true };
  },
}];
