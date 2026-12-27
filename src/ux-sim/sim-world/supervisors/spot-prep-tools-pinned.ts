// SPOT-PREP-TOOLS-PINNED: exercise the shipped catch-up argument builder.
import { catchupArg, loadSpotPolicy, spotAptPackages, spotNativePackages } from '../../../res-graphs/spot-workers.js';
import { nativeBuildShimDir } from '../../../native/native-build-env.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { spotTailscalePinProof } from './spot-tailscale-pin-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-PREP-TOOLS-PINNED',
  title: 'Spot catch-up pins native modules and refuses missing pins',
  async run(ctx) {
    const tailscale = spotTailscalePinProof(ctx.universeRoot);
    if (JSON.stringify(tailscale) !== JSON.stringify({ first: 0, second: 0, version: '1.78.3', downloadPinned: true, wrong: 1, failed: 1, unsupported: 1, arm: 0 }))
      return simWorldFailure('Azure boot installs exact Tailscale and rejects failed or wrong downloads', JSON.stringify(tailscale));
    const packages = catchupArg(loadSpotPolicy(), null).nativePackages;
    if (JSON.stringify(packages) !== JSON.stringify(['node-pty@1.1.0', 'bufferutil@4.1.0']))
      return simWorldFailure('native packages must be pinned', JSON.stringify(packages));
    let rejected = false;
    try { spotNativePackages(['node-pty', 'unversioned-tool']); } catch (e) {
      rejected = e instanceof Error && e.message === 'missing exact spot native pin: unversioned-tool';
    }
    if (!rejected) return simWorldFailure('unversioned native package must be rejected', 'unversioned-tool accepted');
    const apt = catchupArg(loadSpotPolicy(), null).aptPackages;
    if (JSON.stringify(apt) !== JSON.stringify(['ripgrep=14.1.0-1', 'zsh=5.9-6ubuntu2', 'bubblewrap=0.9.0-1ubuntu0.3']))
      return simWorldFailure('spot apt packages must have exact pins', JSON.stringify(apt));
    let aptRejected = false;
    try { spotAptPackages(['unversioned-tool']); } catch (e) { aptRejected = e instanceof Error && e.message === 'missing exact spot apt pin: unversioned-tool'; }
    if (!aptRejected) return simWorldFailure('unknown apt package must be rejected', 'unversioned-tool accepted');
    const home = mkdtempSync(join(ctx.universeRoot, 'spot-pins-'));
    try {
      const bin = join(home, '.bun/bin');
      mkdirSync(bin, { recursive: true });
      mkdirSync(join(home, 'work/.git'), { recursive: true });
      const fake = (name: string, content: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${content}\n`, { mode: 0o755 });
      fake('ssh', `cmd="\${@: -1}"\ncase "$cmd" in\n  'eln --version') echo '0.4.27 91b5660089593eec2a6b5974ac8925f20f34b71c';;\n  *'found=false'*|*'check_packages()'*) exec bash -c "$cmd";;\n  *) echo 'pack: none';;\nesac`);
      fake('bun', `if [ "$1" = x ]; then printf '<%s>' "$@" >> "$HOME/gyp.log"; echo >> "$HOME/gyp.log"; [ "\${FAIL_GYP:-0}" != 1 ]; else node-gyp rebuild 'two words'; fi`);
      fake('git', 'exit 0');
      fake('node', 'exit 0');
      fake('dpkg', `[ "$1 $3" = '--compare-versions ge' ] && [ "$(printf '%s\\n%s\\n' "$2" "$4" | sort -V | head -1)" = "$4" ]`);
      fake('dpkg-query', `if [ "\${READ_FAIL:-0}" = 1 ]; then exit 1; fi\nif [ "\${WRONG_APT:-0}" = 1 ]; then echo installed 0; exit 0; fi\nif [ "\${NEWER_APT:-0}" = 1 ]; then echo installed 99.1-1; exit 0; fi\ncase "\${@: -1}" in ripgrep) echo installed 14.1.0-1;; zsh) echo installed 5.9-6ubuntu2;; bubblewrap) echo installed 0.9.0-1ubuntu0.3;; *) exit 1;; esac`);
      fake('sudo', 'exit 1');
      const script = resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh');
      const aptRun = (aptPackages: string[]) => spawnSync('bash', [script, 'version', 'spot-fake', JSON.stringify({ aptPackages })],
        { env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 30_000 });
      const aptOk = aptRun(apt);
      if (aptOk.status !== 0) return simWorldFailure('pinned apt packages must pass the real spot path', aptOk.stderr);
      const wrongApt = spawnSync('bash', [script, 'version', 'spot-fake', JSON.stringify({ aptPackages: apt })],
        { env: { ...process.env, HOME: home, WRONG_APT: '1' }, encoding: 'utf8', timeout: 30_000 });
      if (wrongApt.status !== 1 || !wrongApt.stderr.includes('packages missing on spot-fake'))
        return simWorldFailure('wrong installed apt version must fail', JSON.stringify({ status: wrongApt.status, stderr: wrongApt.stderr }));
      // An image with a newer build than the pin keeps it: apt does not go back, and the spot was lost for it (12-26).
      const newerApt = spawnSync('bash', [script, 'version', 'spot-fake', JSON.stringify({ aptPackages: apt })],
        { env: { ...process.env, HOME: home, NEWER_APT: '1' }, encoding: 'utf8', timeout: 30_000 });
      if (newerApt.status !== 0) return simWorldFailure('a newer installed apt version must pass', newerApt.stderr);
      const unreadApt = spawnSync('bash', [script, 'version', 'spot-fake', JSON.stringify({ aptPackages: apt })],
        { env: { ...process.env, HOME: home, READ_FAIL: '1' }, encoding: 'utf8', timeout: 30_000 });
      if (unreadApt.status !== 1 || !unreadApt.stderr.includes('packages missing on spot-fake'))
        return simWorldFailure('unreadable apt version must fail', JSON.stringify({ status: unreadApt.status, stderr: unreadApt.stderr }));
      const aptBad = aptRun(['ripgrep']);
      if (aptBad.status !== 2 || aptBad.stdout.trim() !== '{"error":"invalid or unpinned apt package"}' || !aptBad.stderr.includes('invalid or unpinned apt package'))
        return simWorldFailure('real version entrypoint returns a JSON error for an unversioned apt input', JSON.stringify({ status: aptBad.status, stdout: aptBad.stdout, stderr: aptBad.stderr }));
      const badNative = spawnSync('bash', [script, 'version', 'spot-fake', JSON.stringify({ nativePackages: ['node-pty', 'bufferutil@^4.1.0'], repoPaths: ['work'] })],
        { env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 30_000 });
      if (badNative.status !== 2 || !badNative.stderr.includes('invalid or unpinned native package'))
        return simWorldFailure('unpinned native package must fail the real spot path', JSON.stringify({ status: badNative.status, stderr: badNative.stderr }));
      const result = spawnSync('bash', [script, 'version', 'spot-fake', JSON.stringify({ nativePackages: packages, repoPaths: ['work'] })],
        { env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 30_000 });
      let calls: string;
      try { calls = readFileSync(join(home, 'gyp.log'), 'utf8'); } catch { calls = 'missing gyp log'; }
      if (result.status !== 0 || result.stdout.trim() !== JSON.stringify({ eln: '0.4.27 91b5660089593eec2a6b5974ac8925f20f34b71c', pack: 'none', built: false }) || calls !== '<x><node-gyp@11.4.2><rebuild><two words>\n<x><node-gyp@11.4.2><rebuild><two words>\n')
        return simWorldFailure('synthetic pinned request enters real version path and executes node-gyp 11.4.2', JSON.stringify({ status: result.status, stdout: result.stdout, calls, stderr: result.stderr }));
      const broken = spawnSync('bash', [script, 'version', 'spot-fake', JSON.stringify({ nativePackages: packages, repoPaths: ['work'] })],
        { env: { ...process.env, HOME: home, FAIL_GYP: '1' }, encoding: 'utf8', timeout: 30_000 });
      if (broken.status !== 1 || !`${broken.stdout}${broken.stderr}`.includes('native install failed on spot-fake'))
        return simWorldFailure('failed node-gyp must fail spot preparation', JSON.stringify({ status: broken.status, out: broken.stdout, stderr: broken.stderr }));
      ctx.recorder.event('native-pins', { packages, rejected, calls, failedBuildStatus: broken.status });
      return { ok: true };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
