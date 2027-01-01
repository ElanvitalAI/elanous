// FIRST-COMMAND-WARM-AFTER-INSTALL — the Windows installer prepares the real CLI entry once before the first command.
// The outside is synthetic (Bun, package archive, clock and child processes); the PowerShell installer is the real entry point.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const installer = fileURLToPath(new URL('../../../../scripts/install.ps1', import.meta.url));
const helper = fileURLToPath(new URL('../../../../scripts/warm-cli-cache.cjs', import.meta.url));
const require = createRequire(import.meta.url);
const powerShell = process.env.ELANOUS_TEST_POWERSHELL ?? (process.platform === 'win32' ? 'powershell.exe' : 'pwsh');
const EXPECTED_VERSION = '0.4.25';
const UPDATED_VERSION = '0.4.26';
const EXPECTED_WARM_ARGS = '--help';
const runProcess = spawnSync;

interface WarmResult { status: 'ready' | 'failed' | 'timed out'; milliseconds: number }

type WarmCli = (bun: string, entry: string, options?: {
  timeoutMs?: number;
  spawn?: (command: string, args: string[], options: { env: NodeJS.ProcessEnv; stdio: 'ignore'; windowsHide: boolean }) => EventEmitter & { kill?: (signal?: string) => void; unref?: () => void };
}) => Promise<WarmResult>;

function assertPreparationLog(output: string, status: 'ready' | 'failed'): void {
  assert.match(output, new RegExp(`CLI cache preparation ${status} in \\d+ ms`), 'the install log must record preparation duration');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIRST-COMMAND-WARM-AFTER-INSTALL',
  title: 'Install and update prepare the first command without blocking installation',
  async run(ctx) {
    // The current main deliberately lacks the helper after #55989. Keep that as a literal, useful red rather than an infra error.
    if (!existsSync(helper)) {
      const reason = 'warm-cli-cache.cjs is missing';
      ctx.recorder.event('installer-cache-preparation.missing', { helper, reason });
      return simWorldFailure(reason, reason);
    }

    const root = mkdtempSync(join(ctx.universeRoot, 'first-command-warm-'));
    try {
      const home = join(root, 'empty-home');
      const bin = join(root, 'fake-bin');
      const packageDir = join(root, 'staging', 'package');
      const prefix = join(home, 'prefix');
      const calls = join(root, 'calls');
      mkdirSync(join(packageDir, 'scripts'), { recursive: true });
      mkdirSync(join(packageDir, 'bin'), { recursive: true });
      mkdirSync(bin, { recursive: true });
      mkdirSync(home, { recursive: true });
      // ps1-encoding: not-ps1 writes package.json
      writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'elanous', version: EXPECTED_VERSION }));
      // ps1-encoding: not-ps1 writes elanous.mjs
      writeFileSync(join(packageDir, 'bin', 'elanous.mjs'), '// synthetic installed entry point\n');
      // ps1-encoding: not-ps1 writes warm-cli-cache.cjs
      writeFileSync(join(packageDir, 'scripts', 'warm-cli-cache.cjs'), readFileSync(helper));

      const fakeBun = join(bin, 'bun');
      // ps1-encoding: not-ps1 fixture POSIX bun shim
      writeFileSync(fakeBun, `#!/bin/sh
if [ "$1" = "--version" ]; then echo 1.5.0; exit 0; fi
if [ "$1" = "add" ]; then
  for arg in "$@"; do case "$arg" in *.tgz) archive="$arg";; esac; done
  mkdir -p node_modules/elanous
  exec tar -xzf "$archive" -C node_modules/elanous --strip-components=1
fi
case "$1" in
  */scripts/warm-cli-cache.cjs) exec "$REAL_BUN" "$@";;
  */bin/elanous.mjs) printf '%s\\n' "$*" >> "$CALLS"; exit "${'${FAIL_WARM:-0}'}";;
esac
exit 1
`);
      chmodSync(fakeBun, 0o755);
      const archive = join(root, 'elanous.tgz');
      const pack = () => runProcess('tar', ['-czf', archive, '-C', join(root, 'staging'), 'package'], { encoding: 'utf8' });
      assert.equal(pack().status, 0, 'synthetic package archive must be created');

      const env = {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        ELANOUS_INSTALL_PREFIX: prefix,
        ELANOUS_INSTALL_NO_USER_PATH: '1',
        ELANOUS_INSTALL_LANG: 'en',
        REAL_BUN: process.execPath,
        CALLS: calls,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        OS: 'Unix',
      };
      const install = (extra: Partial<NodeJS.ProcessEnv> = {}) => runProcess(powerShell, [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installer,
        '-Source', archive, '-Prefix', prefix, '-NoModifyPath',
      ], { cwd: home, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000 });
      const output = (result: ReturnType<typeof install>) => `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      const entry = () => join(prefix, 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs');
      const command = () => spawnElanousSync(['--version'], {
        bin: entry(), cwd: home, stateDir: home, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });

      // C1: a clean install prepares exactly once, and the first command uses the installed entry successfully.
      const first = install();
      assert.equal(first.status, 0, output(first));
      assertPreparationLog(output(first), 'ready');
      assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [`${entry().replace('/current/', '/versions/0.4.25/')} ${EXPECTED_WARM_ARGS}`]);
      const firstCommand = command();
      const laterCommand = command();
      assert.equal(firstCommand.status, 0, `${firstCommand.stderr ?? ''}`);
      assert.equal(laterCommand.status, 0, `${laterCommand.stderr ?? ''}`);
      assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 3, 'first and later commands do not prepare a second time');
      ctx.recorder.event('installer-cache-preparation.install', { status: first.status, warmCalls: 1, firstCommand: firstCommand.status, laterCommand: laterCommand.status });

      // C1 update half: a new version is prepared once at the same real install entry point.
      // ps1-encoding: not-ps1 writes package.json
      writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'elanous', version: UPDATED_VERSION }));
      assert.equal(pack().status, 0, 'updated synthetic package archive must be created');
      const update = install();
      assert.equal(update.status, 0, output(update));
      assertPreparationLog(output(update), 'ready');
      assert.match(readFileSync(calls, 'utf8'), new RegExp(`versions/0\\.4\\.26/node_modules/elanous/bin/elanous\\.mjs ${EXPECTED_WARM_ARGS}`));
      ctx.recorder.event('installer-cache-preparation.update', { status: update.status, warmCalls: 2 });

      // E1: preparation failure does not roll back the installation or prevent today's first command.
      const failed = install({ FAIL_WARM: '1' });
      assert.equal(failed.status, 0, output(failed));
      assertPreparationLog(output(failed), 'failed');
      const afterFailure = command();
      assert.equal(afterFailure.status, 0, `${afterFailure.stderr ?? ''}`);
      ctx.recorder.event('installer-cache-preparation.failure', { status: failed.status, firstCommand: afterFailure.status });

      // E1 timeout half: the helper kills the stuck child and reports timeout, never ready.
      const { warmCli } = require(helper) as { warmCli: WarmCli };
      let killed = false;
      const timedOut = await warmCli('bun', 'entry', {
        timeoutMs: 5,
        spawn: () => {
          const child = new EventEmitter() as EventEmitter & { kill: () => void; unref: () => void };
          child.kill = () => { killed = true; child.emit('exit', 0); };
          child.unref = () => undefined;
          return child;
        },
      });
      assert.equal(killed, true, 'timeout must kill the stuck preparation child');
      assert.equal(timedOut.status, 'timed out', 'timeout must not become ready');
      ctx.recorder.event('installer-cache-preparation.timeout', { status: timedOut.status, killed });

      // U1: the same install and first command work when the home had no pre-existing files.
      assert.equal(existsSync(home), true);
      assert.equal(command().status, 0, 'first command succeeds in the empty synthetic home');
      ctx.recorder.event('installer-cache-preparation.empty-home', { installStatus: first.status, firstCommandStatus: firstCommand.status });
      return { ok: true };
    } catch (error) {
      const reason = `FIRST-COMMAND-WARM-AFTER-INSTALL failed: ${String(error)}`;
      ctx.recorder.event('installer-cache-preparation.failure', { reason });
      return simWorldFailure(reason, reason);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
