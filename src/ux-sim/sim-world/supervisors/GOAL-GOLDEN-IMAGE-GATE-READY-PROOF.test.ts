import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compilerSetup, verifyWorker, workerProbe, workerSetup } from '../../../../scripts/dr/golden-worker.js';
import { loadHandSpawnPolicy } from '../../../kit/hand-spawn/policy.js';
import { workerFixture } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import { serverBunPolicy } from '../../../kit/server-bun/index.js';
import { DEFAULT_HQ_REPO_SEGMENTS, DEFAULT_SEAT_STATE_SEGMENTS } from '../../../kit/resource-facts/defaults.js';

test('GOLDEN-IMAGE-GATE-READY: fresh worker clears four lanes, removing the official guard blocks publication', () => {
  const home = mkdtempSync(join(tmpdir(), 'worker-boot-'));
  const bin = join(home, '.bun/bin');
  const mirror = join(home, ...DEFAULT_HQ_REPO_SEGMENTS);
  const staged = join(home, 'staged');
  const seat = join(staged, ...DEFAULT_SEAT_STATE_SEGMENTS);
  const env = { HOME: home, PATH: bin + ':/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' };
  function shell(script: string) {
    return spawnSync('bash', ['-s'], { input: script, env, cwd: home, encoding: 'utf8' });
  }
  try {
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(seat, 'bin'), { recursive: true });
    workerFixture(seat);
    // Synthetic tool and hardware events. Git, installation paths and the probe itself are real.
    for (const [name, body] of Object.entries({
      bun: `if [ "$1" = --version ]; then echo ${serverBunPolicy().version}; else mkdir -p node_modules/.bin; touch node_modules/.bin/tsc; chmod +x node_modules/.bin/tsc; fi`,
      typst: 'true', pwsh: 'true',
      node: 'echo v26.0', gh: 'true', codex: `echo codex-cli ${loadHandSpawnPolicy().codex.pinVersion}`, tailscale: 'true', eln: 'echo 0.4.23',
      df: 'printf "header\\nroot 1 1 80000000 1%% /\\n"',
    })) writeFileSync(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    const setup = shell(`set -e
      git init -q -b main seed
      echo lock > seed/bun.lock
      git -C seed add bun.lock
      git -C seed -c user.name=test -c user.email=test@example.invalid commit -qm base
      git clone -q --bare seed "${mirror}"
      pwa="$HOME/.local/share/elanous/current/node_modules/elanous/apps/pwa/out"
      mkdir -p "$pwa"; echo page > "$pwa/index.html"
      ${workerSetup(staged)}`);
    expect(setup.status, setup.stderr).toBe(0);
    const probe = () => shell(workerProbe());
    const good = probe();
    expect(good.status, good.stderr).toBe(0);
    const verify = (output: string) => verifyWorker(output.replace(/^mem_total_kb=.*$/m, 'mem_total_kb=32000000'), Date.now() / 1000, '0.4.23');
    const said = verify(good.stdout);
    expect(said.checks.filter(c => !c.ok)).toEqual([]);
    for (const id of ['node_modules', 'mirror_clean', 'source_managed', 'source_whole', 'history_whole', 'no_login']) expect(said.checks.map(c => c.id)).toContain(id);
    // A login on the image goes to every machine made from it. The line names the file, never what is in it.
    writeFileSync(join(home, '.netrc'), 'made-up-value');
    const carries = probe().stdout;
    expect(() => verify(carries)).toThrow(/logins: LOGIN ~\/[.]netrc/);
    expect(carries).not.toContain('made-up-value');
    rmSync(join(home, '.netrc'));
    rmSync(join(home, ...DEFAULT_SEAT_STATE_SEGMENTS, 'OP/tools/hq-find-guard/bin/bun'));
    const bad = probe();
    expect(bad.status).toBe(1);
    expect(() => verify(bad.stdout)).toThrow(/pregate: gate_runtime/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('GOLDEN-WORKER-COMPILER: an image without make gets the compiler packages before the modules are built, an image with one is left alone', () => {
  const bin = mkdtempSync(join(tmpdir(), 'worker-compiler-'));
  const stub = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  const run = () => spawnSync('/bin/bash', ['-c', compilerSetup()], { env: { PATH: bin }, encoding: 'utf8' });
  try {
    stub('sudo', 'echo "$@"');
    stub('g++', 'true');
    stub('python3', 'true');
    expect(run().stdout).toContain('build-essential');
    stub('make', 'true');
    expect(run().stdout).toBe('');
    const setup = workerSetup.toString();
    expect(setup.indexOf('compilerSetup()')).toBeLessThan(setup.indexOf('bun install --frozen-lockfile'));
  } finally { rmSync(bin, { recursive: true, force: true }); }
});
