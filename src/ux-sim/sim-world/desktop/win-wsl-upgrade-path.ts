import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, fstatSync, fsyncSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import windowsPolicy from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import { windowsToWslPath } from '../../../../apps/desktop/src/wsl-path.js';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { createNativeHost, createWindowsFallbackHost, nativePaths, type Spawn } from '../../../../apps/desktop/src/first-run-win-native.js';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { applyWindowsMode } from '../../../cli/doctor-fix.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { adoptSeat, readSeats, seatsFile } from '../../../kit/compute-grant/client.js';
import { readUserConfig, writeUserConfig } from '../../../nexus/config/user-config.js';
import { createFileBackend, readSecretsFileRaw, setSecretFileSyncHooksForTest } from '../../../nexus/config/secrets/file-backend.js';
import { currentBackendId, useBackend } from '../../../nexus/config/secrets/index.js';
import type { Dpapi } from '../../../platform/dpapi.js';
import { ProjectStore } from '../../../project/project-store.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WSL-UPGRADE-PATH',
  title: 'Windows native to WSL and back across kit restart and failed imports',
  run: ctx => runUpgrade(ctx),
}];

type MenuDriver = (flag: '--wsl' | '--native', localAppData: string,
  runCli: (args: readonly string[]) => Promise<{ code: number; stdout: string }>) => Promise<void>;

type NativeCheck = (host: {
  home: string; localAppData: string; env: NodeJS.ProcessEnv; events: string[]; approvals: boolean[];
  selectSide: (side: 'windows' | 'wsl') => void;
  lines: string[]; stateDir: string; execute: (flag: '--wsl' | '--native', consent?: true | ((q: string) => boolean)) => Promise<number>; mode: () => string;
}) => Promise<void>;

// The simulated Linux child writes to the runner's filesystem, but reports Linux paths over stdout.
export function wslFixturePath(path: string) {
  if (path.startsWith('/')) return path;
  const mapped = windowsToWslPath(path);
  assert.ok(mapped);
  return mapped;
}

export async function runUpgrade(ctx: SimWorldScenarioContext, menu?: MenuDriver, check?: NativeCheck, stateGeneration?: number) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const backend = currentBackendId();
    const profile = join(ctx.universeRoot, 'Windows'), target = join(ctx.universeRoot, 'Linux');
    const home = join(profile, 'isolated');
    const localAppData = join(home, 'Local'), policy = firstRunPolicy();
    const blobs = new Map<string, Uint8Array>();
    const token = randomUUID(), secret = randomUUID();
    const lines: string[] = [];
    let damaged = false;
    const dpapi: Dpapi = {
      available: () => true,
      protect(bytes) { const id = randomUUID(); blobs.set(id, bytes.slice()); return Buffer.from(id); },
      unprotect(bytes) {
        const value = blobs.get(Buffer.from(bytes).toString());
        if (damaged || !value) throw new Error(secret);
        return value.slice();
      },
    };
    function select(root: string) {
      setElanousConfigDir(root);
      setSecretFileSyncHooksForTest(root === home ? { platform: 'win32', dpapi, warn: line => lines.push(line) } : { platform: 'linux', sync(fd) {
        // Match Windows file-backend durability without enabling DPAPI in the Linux guest.
        if (!fstatSync(fd).isDirectory()) fsyncSync(fd);
      } });
    }
    try {
      useBackend('file');
      select(home);
      mkdirSync(home, { recursive: true });
      mkdirSync(target, { recursive: true });
      writeUserConfig({ stateGeneration, version: 1, global: { tools: 'readonly' }, tabs: {} });
      await adoptSeat({ relay: 'https://relay.invalid', grant: 'grant_lab', seat: 'seat-A', from: 'Lab', jobs: [], token,
        until: '2027-01-04T00:00:00Z', redeemedAt: '2026-12-16T00:00:00Z' }, seatsFile(home));
      await adoptSeat({ relay: 'https://relay.invalid', grant: 'grant_device', seat: 'seat-B', from: 'Lab', jobs: [], token,
        until: '2027-01-04T00:00:00Z', redeemedAt: '2026-12-16T00:00:00Z' }, join(home, 'grant-seats.json'));
      await createFileBackend().set('EXA_API_KEY', secret);
      const store = new ProjectStore();
      const item = store.create({ name: '연습' });
      const project = join(store.dir, item.id + '.yaml');
      writeFileSync(project, JSON.stringify({ ...item, primaryFolder: 'C:\\작업\\연습' }));
      const original = () => [project, seatsFile(home), join(home, 'grant-seats.json'), join(home, 'config.json'), join(home, 'secrets.json')].map(file => readFileSync(file, 'utf8'));
      const before = original();
      assert.ok(before.at(-1)?.includes('dpapi:v1:') && !before.at(-1)?.includes(secret));
      const paths = nativePaths(localAppData, home);
      mkdirSync(dirname(paths.shim), { recursive: true });
      writeFileSync(paths.shim, 'rem elanous-wrapper\r\n"C:\\lab\\bun.exe" "%~dp0elanous.mjs" %*\r\n');
      mkdirSync(dirname(paths.runtime), { recursive: true });
      const httpPort = windowsPolicy.windows.simulation.daemon_port;
      const baseUrl = `http://127.0.0.1:${httpPort}`;
      writeFileSync(paths.runtime, JSON.stringify({ pid: 777, httpPort }));
      const events: string[] = [];
      let windows = true, linux = false, wrongPlatform = false, scheduled = false, deletes = 0;
      let stopState: 'active' | 'failed' | 'empty' | undefined;
      let clock = 0;
      let legacy = false, missingSha = false;
      const spawnImpl = ((_command: string, args: readonly string[]) => {
        const child = Object.assign(new EventEmitter(), { unref() {} });
        if (args.includes('stop')) {
          events.push('native.stop');
          windows = false;
          queueMicrotask(() => child.emit('close', 0));
        } else {
          assert.ok(args.includes('run'));
          events.push('native.start');
          windows = !linux;
        }
        return child;
      }) as unknown as Spawn;
      const fetchImpl = (async (url: string) => {
        assert.equal(url, `${baseUrl}/v1/health`);
        if (stopState === 'active') throw new DOMException('health timeout', 'TimeoutError');
        if (!linux && !windows) throw new Error('offline');
        const platform = linux || wrongPlatform ? 'linux' : 'win32';
        events.push('health.' + platform);
        const identity = legacy ? (windows ? { limitedMode: { reasons: ['native'] } } : {}) : { platform };
        return Response.json({ ok: true, nexusVersion: '0.4.17', daemonSha: missingSha ? undefined : 'abc123def', ...identity });
      }) as unknown as typeof fetch;
      const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_LANG: 'en', ProgramFiles: profile, SystemRoot: profile, LOCALAPPDATA: localAppData, USERPROFILE: home };
      const native = createNativeHost({ policy, home, localAppData, env, spawnImpl, killPid: () => assert.fail('unexpected process kill'), isAlive: () => windows, fetchImpl, sleep: async () => {} });
      mkdirSync(dirname(native.markerPath), { recursive: true });
      const marker = '{"mode":"native","since":"2026-12-16","codes":[]}\n';
      writeFileSync(native.markerPath, marker);
      const log = join(localAppData, 'Elanous', 'setup-kit', policy.windowsKit.logFile);
      function reboot() {
        windows = false;
        if (!scheduled) return;
        scheduled = false;
        events.push('kit.resume');
        linux = true;
        appendFileSync(log, 'Elanous lab setup\nelanous-ready\ncheck Elanous OK\n');
      }
      let decline = true;
      let installed = false;
      const approvals: boolean[] = [];
      function launch() {
        const wsl = createWindowsHost({ policy, localAppData, env, wslExec: async () => assert.fail('unexpected WSL process'), sleep: async () => {}, resumeRunning: async () => false, reg: async () => true,
          launchKit: async (_path, elevated) => {
            assert.equal(windows, false);
            scheduled = !decline && !installed;
            approvals.push(elevated);
            if (installed) appendFileSync(log, 'Elanous lab setup\nelanous-ready\ncheck Elanous OK\n');
            else if (!decline) appendFileSync(log, 'Elanous lab setup\nRestart Windows; setup continues\n');
            return { code: decline ? 1 : 0, declined: decline };
          } });
        return createWindowsFallbackHost({ native, now: () => clock, sleep: async ms => { clock += ms; }, wsl: { ...wsl,
          runCli: async (args, opts) => {
            if (args[1] === 'wsl-chats') {
              assert.ok(!windows && !linux, 'the chats go while Elanous is stopped on both sides');
              events.push('wsl.chats');
              select(target);
              try {
                const input = opts?.input;
                assert.ok(input);
                const told = await applyWindowsMode('wsl-chats', { platform: 'linux', env, stdinText: async () => input, drivePath: path => path });
                return { code: told.ok ? 0 : 1, stdout: `a login shell says hello\n${told.line}\n` };
              } finally { select(home); }
            }
            if (args[1] === 'wsl-state') {
              select(target);
              try {
                const stamp = await applyWindowsMode('wsl-state', { platform: 'linux', env });
                return { code: stamp.ok ? 0 : 1, stdout: stamp.line };
              } finally { select(home); }
            }
            if (stopState) events.push('wsl.show');
            assert.deepEqual(args, ['nexus', 'show', '--json']);
            return { code: 0, stdout: JSON.stringify({ urls: { rest: { loopback: `${baseUrl}/v1/` } } }) };
          },
          runDaemonHost: async (command, args) => {
            if (stopState && args.includes('is-active')) {
              assert.deepEqual([command, ...args], ['systemctl', '--user', 'is-active', 'elanous-nexus.service']);
              events.push('wsl.' + stopState);
              return { code: stopState === 'active' ? 0 : 3, stdout: stopState === 'empty' ? '' : stopState + '\n' };
            }
            if (check && args.includes('restart')) { linux = true; events.push('wsl.restart'); return { code: 0, stdout: '' }; }
            assert.deepEqual([command, ...args], ['systemctl', '--user', 'stop', 'elanous-nexus.service']);
            events.push('wsl.stop');
            linux = stopState === 'active' || stopState === 'empty';
            return { code: stopState ? 1 : 0, stdout: '' };
          },
        }, run: async (command, args) => {
          assert.equal(command, 'schtasks.exe');
          assert.deepEqual(args, ['/Delete', '/TN', 'ElanousSetupResume', '/F']);
          deletes++;
          scheduled = false;
          return { code: 0, stdout: '' };
        }, readCheck: () => null, locale: 'en', ...(check ? { windowsState: home } : {}),
          transferCli: async (args, options) => {
            assert.deepEqual(args.filter(arg => arg !== '--yes'), ['doctor', 'wsl-transfer']);
            assert.equal(options.onLine, undefined);
            const said: string[] = [];
            let code = 0;
            // Through the command itself: an option in a place it does not know ends here, not on a person's PC (12-30).
            const line = new Command().enablePositionalOptions().exitOverride();
            registerDoctorCommand(line, { platform: 'win32', home: profile, env, out: { log: (text: string) => { said.push(text); } }, setExitCode: n => { code = n; }, wslProcess: {
              runCli: async (argv, opts) => {
                assert.deepEqual(argv, ['doctor', 'wsl-receive']);
                const input = opts.input;
                assert.ok(input && !input.includes(secret) && !input.includes(token));
                select(target);
                try {
                  const received = await applyWindowsMode('wsl-receive', { platform: 'linux', env, stdinText: async () => input });
                  const receipt: string = received.line;
                  const stdout = received.ok ? receipt.replace(/\n(.+)$/, (_, path: string) => '\n' + wslFixturePath(path)) : receipt;
                  lines.push(stdout);
                  return { code: received.ok ? 0 : 1, stdout };
                } finally { select(home); }
              },
              runDaemonHost: async (command, args) => {
                linux = true;
                events.push('wsl.restart');
                assert.deepEqual([command, ...args], ['systemctl', '--user', 'restart', 'elanous-nexus.service']);
                return { code: 0, stdout: '' };
              },
            } });
            for (const command of line.commands) command.exitOverride().configureOutput({ writeErr: () => {} });
            await line.parseAsync([...args], { from: 'user' });
            lines.push(said.join('\n'));
            return { code, stdout: said.join('\n') };
          },
        });
      }
      const execute = async (flag: '--wsl' | '--native' | 'wsl-resume', consent?: true | ((q: string) => boolean)) => {
        let code = -1;
        const runCli = async (args: readonly string[]) => {
          code = 0;
          const program = new Command();
          registerDoctorCommand(program, {
            platform: 'win32', home, env, windowsHost: launch(),
            queryWslService: async () => installed ? 0 : 1060 & 0xff, // the CLI runs in Bun, which keeps 8 bits of an exit code on Windows
            confirmWindowsMode: async q => typeof consent === 'function' ? consent(q) : true,
            out: { log: (line: string) => { lines.push(line); } }, setExitCode: n => { code = n; },
          });
          await program.parseAsync([...args], { from: 'user' });
          return { code, stdout: lines.at(-1)! };
        };
        if (menu && flag !== 'wsl-resume') await menu(flag, localAppData, runCli);
        else await runCli(['doctor', flag, ...(consent === true ? ['--yes'] : [])]);
        return code;
      };
      if (check) {
        decline = false;
        installed = true;
        await check({ selectSide: side => select(side === 'windows' ? home : target), home, localAppData, env, events, approvals, lines, stateDir: paths.stateDir, execute, mode: () => launch().mode() });
        assert.ok(before.every((v, i) => original()[i] === v));
        assert.equal(readFileSync(native.markerPath, 'utf8'), marker);
        assert.ok(lines.every(line => !line.includes(secret) && !line.includes(token)));
        return { ok: true as const };
      }
      assert.equal(await execute('--wsl'), 1);
      assert.match(lines.at(-1)!, /declined/);
      assert.equal(readFileSync(native.markerPath, 'utf8'), marker);
      assert.ok(before.every((v, i) => original()[i] === v));
      decline = false;
      for (const fail of [true, false]) {
        damaged = fail;
        approvals.length = 0;
        assert.equal(await execute('--wsl'), 0);
        assert.match(lines.at(-1)!, menu ? /"status":"pending"/ : /Restart Windows/);
        assert.equal(native.marker()?.handover, 'wsl-restart');
        assert.ok(before.every((v, i) => original()[i] === v));
        reboot();
        assert.equal(events.at(-1), 'kit.resume');
        const pending = readFileSync(native.markerPath, 'utf8');
        events.length = 0;
        if (fail) stopState = 'active';
        const exit = await execute('wsl-resume');
        assert.deepEqual(approvals, [true]);
        if (fail) {
          assert.equal(exit, 1);
          assert.match(lines.at(-1)!, /not-returned|return to Windows did not finish/);
          assert.deepEqual(events, ['wsl.stop', 'wsl.active', 'native.start']);
          assert.equal(readFileSync(native.markerPath, 'utf8'), pending);
          assert.equal(launch().upgradePending(), true);
          assert.equal(linux, true);
          events.length = 0;
          stopState = undefined;
          assert.equal(await execute('--native'), 0);
          assert.deepEqual(events, ['wsl.stop', 'native.start', 'health.win32', 'health.win32']);
          assert.equal(launch().upgradePending(), false);
          assert.equal(readFileSync(native.markerPath, 'utf8'), marker);
        } else assert.equal(exit, 0);
      }
      assert.equal(launch().mode(), 'wsl');
      select(target);
      assert.equal(readUserConfig().global.tools, 'readonly');
      assert.deepEqual(readSeats(seatsFile(target)).map(s => s.seat), ['seat-A', 'seat-B']);
      assert.ok(readSeats(seatsFile(target))[0]?.token === token);
      const vault = readSecretsFileRaw().secrets;
      assert.equal(Object.keys(vault).length, 1);
      assert.ok(vault.EXA_API_KEY === secret);
      assert.deepEqual(new ProjectStore().list().map(p => p.primaryFolder), ['/mnt/c/작업/연습']);
      select(home);
      assert.deepEqual(events.slice(-2), ['wsl.restart', 'health.linux']);
      events.length = 0;
      stopState = 'active';
      const beforeTimeout = lines.length;
      assert.equal(await execute('--native'), 1);
      assert.equal(events.filter(event => event === 'native.start').length, 0);
      assert.equal(native.marker(), null);
      assert.equal(lines.slice(beforeTimeout).filter(line => /retry|"status":"failed"/.test(line)).length, 1);
      assert.deepEqual(events, ['wsl.stop', 'wsl.active']);
      events.length = 0;
      if (!menu) {
        stopState = 'empty';
        const beforeEmpty = lines.length;
        const emptyResult = await execute('--native');
        assert.equal(events.filter(event => event === 'native.start').length, 0);
        assert.equal(emptyResult, 1);
        assert.equal(lines.slice(beforeEmpty).filter(line => /retry/.test(line)).length, 1);
        assert.deepEqual(events, ['wsl.stop', 'wsl.empty', 'wsl.show', 'health.linux']);
        events.length = 0;
      }
      stopState = 'failed';
      assert.equal(await execute('--native'), 0);
      assert.deepEqual(events, ['wsl.stop', 'wsl.failed', 'native.start', 'health.win32', 'health.win32']);
      stopState = undefined;
      assert.equal(launch().mode(), 'native');
      assert.equal(readFileSync(native.markerPath, 'utf8'), marker);
      assert.ok(before.every((v, i) => original()[i] === v));
      assert.equal(await execute('--wsl'), 0);
      assert.equal(scheduled, true);
      assert.equal(await execute('--native'), 0);
      assert.equal(deletes, 2);
      events.length = 0;
      reboot();
      assert.deepEqual(events, []);
      assert.equal((await launch().connect())?.kind, 'up');
      assert.equal(launch().upgradePending(), false);
      assert.equal(await execute('--wsl'), 0);
      reboot();
      assert.equal(await execute('wsl-resume'), 0);
      wrongPlatform = true;
      const beforeFailure = lines.length;
      assert.equal(await execute('--native'), 1);
      assert.equal(lines.slice(beforeFailure).filter(line => /retry|"status":"failed"/.test(line)).length, 1);
      assert.match(lines.at(-1)!, menu ? /"status":"failed"/ : /retry/);
      assert.equal(launch().mode(), 'wsl');
      wrongPlatform = false;
      assert.equal(await execute('--native'), 0);
      if (!menu) {
        // A subsequent attempt with WSL already installed must launch the user kit without UAC.
        installed = true;
        legacy = true;
        const beforeUnknown = lines.length;
        assert.equal(await execute('--wsl'), 1);
        assert.equal(lines.slice(beforeUnknown).filter(line => /settings could not be copied/.test(line)).length, 1);
        assert.equal(launch().mode(), 'native');
        legacy = false;
        approvals.length = 0;
        assert.equal(await execute('--wsl'), 0);
        legacy = true;
        assert.deepEqual(approvals, [false]);
        missingSha = true;
        assert.equal(await execute('--native'), 1);
        assert.equal(launch().mode(), 'wsl');
        missingSha = false;
        assert.equal(await execute('--native'), 0);
        assert.equal(launch().mode(), 'native');
      }
      assert.ok(lines.every(line => !line.includes(secret) && !line.includes(token)), 'secret in output');
      ctx.recorder.event('windows.mode.roundtrip', { approvals: approvals.length, vault: Object.keys(vault).length, mode: launch().mode() });
      return { ok: true as const };
    } finally {
      setSecretFileSyncHooksForTest(null);
      useBackend(backend);
      if (previous && source) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
}
