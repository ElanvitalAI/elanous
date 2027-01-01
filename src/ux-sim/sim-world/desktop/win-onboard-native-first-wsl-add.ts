import assert from 'node:assert/strict';
import windowsPolicy from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import type { SimWorldScenario } from '../types.js';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { PassThrough } from 'node:stream';
import { windowsState } from '../../../../apps/desktop/src/first-run-win.js';
import { FirstRunSetup, firstRunPolicy, type KitRun, type SetupDeps } from '../../../../apps/desktop/src/first-run-setup.js';
import { createNativeHost, createWindowsFallbackHost, nativeFallbackPolicy, type Spawn, type WslHost } from '../../../../apps/desktop/src/first-run-win-native.js';

const SHIM = '@echo off\r\nrem elanous-wrapper\r\n"C:\\Users\\staff01\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** `upgradeOut` is what the fake `doctor --upgrade --json` prints (the default is a complete upgrade). */
export function scene(failure: string, upgradeOut = '{"complete":true}') {
  const root = mkdtempSync(join(tmpdir(), 'win-native-scene-'));
  const local = join(root, 'Local');
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const daemon = { up: false };
  const runtime = join(home, '.elanous', 'nexus', 'runtime.json');
  const shells = nativeFallbackPolicy().installShells;
  const pwsh = 'C:\\Tools\\PwSh.EXE';
  const order: string[] = [];
  const installers: string[] = [];
  const spawnImpl = ((command: string, args: readonly string[]) => {
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const out = new PassThrough();
    Object.assign(child, { stdout: out, stderr: new PassThrough(), stdin: new PassThrough(), exitCode: null, kill: () => true, unref: () => undefined });
    const close = (code: number) => { out.end(); (child.stderr as PassThrough).end(); setTimeout(() => { child.exitCode = code; child.emit('close', code); }, 1); };
    setTimeout(() => {
      if (shells.some(shell => shell.toLowerCase() === win32.basename(command).toLowerCase())) {
        installers.push(command);
        order.push('install');
        out.write('dependencies not in the local bun cache\n');
        if (failure === 'native' || failure === 'existing-failure') { close(1); return; }
        mkdirSync(join(local, 'elanous', 'bin'), { recursive: true });
        writeFileSync(join(local, 'elanous', 'bin', 'elanous.cmd'), SHIM);
        writeFileSync(join(local, 'elanous', 'install.json'), '{"version":"0.4.16-dev.0","channel":"dev"}');
        close(0);
      } else if (args.includes('doctor')) {
        order.push(args.slice(1).join(' '));
        if (!daemon.up) throw new Error('doctor before wake');
        if (args.includes('--upgrade')) { out.write(upgradeOut); close(0); return; }
        const items = ['git', 'node', 'python', 'codex'].map(id => {
          order.push(id);
          return { id, result: failure === 'partial' && id === 'python' ? 'failed' : 'fixed' };
        });
        const exitCode = failure === 'partial' ? 1 : 0;
        out.write(JSON.stringify({ results: { items, exitCode } }));
        close(exitCode);
      } else if (args.includes('run')) {
        daemon.up = true;
        mkdirSync(join(home, '.elanous', 'nexus'), { recursive: true });
        writeFileSync(runtime, JSON.stringify({ pid: 777, httpPort: windowsPolicy.windows.simulation.daemon_port }));
      } else if (args.includes('stop')) { daemon.up = false; rmSync(runtime, { force: true }); close(0); }
      else if (args.includes('sign-in')) { out.write('{"t":"done","ok":false,"reason":"no-subscription"}\n'); close(0); }
      else { out.write(args.includes('list') ? 'no secrets\n' : '{"found":[]}\n'); close(0); }
    }, 0);
    return child;
  }) as unknown as Spawn;
  const native = createNativeHost({
    policy: firstRunPolicy(), localAppData: local, home, spawnImpl, sleep: tick, isAlive: (pid) => daemon.up && pid === 777,
    which: name => name === shells[0] ? pwsh : null,
    shellExists: path => path === pwsh,
    installerText: () => "$bunVersion = '1.4.2'\n",
    fetchImpl: (async () => {
      if (!daemon.up) throw new Error('ECONNREFUSED');
      return new Response(JSON.stringify({ ok: true, nexusVersion: '0.4.16-dev.0', platform: 'win32', daemonSha: 'abc123', setupMode: true }));
    }) as unknown as typeof fetch,
  });
  const modes: string[] = [];
  let existing = failure.startsWith('existing');
  const wslUrl = 'http://127.0.0.1:' + windowsPolicy.windows.simulation.daemon_port;
  const wsl = {
    health: async () => ({ up: true, baseUrl: wslUrl, setupMode: false }),
    runDaemonHost: async (_command: string, args: string[]) => {
      if (failure === 'active') {
        order.push(args[1]!);
        return args.includes('is-active') ? { code: 0, stdout: 'active' } : { code: 1, stdout: '' };
      }
      assert.deepEqual(args, ['--user', 'stop', 'elanous-nexus.service']);
      return { code: 0, stdout: '' };
    },
    clearReopen: async () => {},
    resolveBin: () => 'wsl',
    detect: async () => existing ? { state: 'healthy', bin: 'wsl', baseUrl: wslUrl } : windowsState({ kind: 'wsl-missing' }, failure === 'attach' || failure === 'incomplete-resume'),
    runKit: async (run: KitRun) => {
      order.push('kit');
      modes.push(run.mode);
      if (failure === 'success') existing = true;
      return { ok: failure === 'success', declined: failure === 'declined', restartPending: failure === 'restart' };
    },
  } as unknown as WslHost;
  const host = createWindowsFallbackHost({ wsl, native, run: async () => ({ code: 0, stdout: '' }), readCheck: () => null });
  const opened: string[] = [];
  const offers: string[] = [];
  const deps: SetupDeps = {
    platform: 'win32', uid: 0, windowsHost: host, flow: 'wsl',
    ...(failure === 'no-ask' ? { wslPrecheck: async () => { order.push('precheck'); throw new Error('no dialog'); } } : {}),
    detect: () => host.detect(), resolveBin: () => host.resolveBin(), health: () => host.health(),
    runCli: (args, opts) => host.runCli(args, opts),
    runKit: run => host.runKit(run), isRegistered: () => true,
    run: async () => { throw new Error('unexpected command'); },
    httpGet: async () => { throw new Error('unexpected download'); },
    saveInstaller: () => { throw new Error('unexpected installer'); },
    spawnSignIn: () => { throw new Error('unexpected sign-in'); },
    readConsent: () => null, writeConsent: () => {}, openInPane: () => {}, sleep: tick,
    openApp: url => opened.push(url),
  };
  const setup = new FirstRunSetup(deps);
  const start = () => setup.start(undefined, 'ko', failure === 'incomplete-resume' ? 'resume' : undefined, failure === 'no-ask' ? undefined : {
    native,
    ask: async (options: { buttons: string[]; detail: string }) => {
      order.push('offer');
      if (failure === 'partial') assert.match(options.detail, /python.*끝나지 않았습니다.*eln doctor --fix --yes/);
      offers.push(...options.buttons);
      assert.equal((await host.health()).up, true);
      return { response: failure === 'later' ? 1 : 0 };
    },
  });
  const reopen = async () => {
    const next = new FirstRunSetup(deps);
    try {
      await next.start(undefined, 'en', failure === 'restart' ? 'resume' : undefined, { native, ask: async () => ({ response: 1 }) });
    } finally { next.dispose(); }
  };
  return { start, reopen, setup, order, modes, installers, offers, opened, host, native, root };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-ONBOARD-NATIVE-FIRST-WSL-ADD',
  title: 'Windows stays available when adding WSL',
  async run(ctx) {
    for (const outcome of ['no-ask', 'later', 'partial', 'declined', 'failed', 'active', 'restart', 'attach', 'incomplete-resume', 'native', 'success', 'existing', 'existing-failure']) {
      const s = scene(outcome);
      try {
        await s.start();
        assert.ok(s.installers.length, 'flow wsl 에서 nativeInstaller 호출 0');
        const expected = ['install'];
        if (outcome !== 'native' && outcome !== 'existing-failure') {
          expected.push('doctor --fix --yes --json', 'git', 'node', 'python', 'codex', 'doctor --upgrade --json');
          if (outcome !== 'existing' && outcome !== 'no-ask') expected.push('offer');
          if (outcome !== 'existing' && outcome !== 'later' && outcome !== 'no-ask') expected.push('kit');
        }
        if (outcome === 'native') {
          // Automatic installer retries are allowed. No doctor or WSL may follow them.
          assert.ok(s.order.every(step => step === 'install'));
          assert.deepEqual(s.offers, []);
          assert.deepEqual(s.opened, []);
          assert.match(JSON.stringify(s.setup.snapshot().steps), /doctor --fix/);
          continue;
        }
        if (outcome === 'active') {
          assert.deepEqual(s.order, [...expected, 'stop', 'is-active']);
          assert.deepEqual(s.opened, []);
          assert.match(JSON.stringify(s.setup.snapshot().steps), /다시 시도|retry/);
          continue;
        }
        assert.deepEqual(s.order, expected, outcome);
        assert.equal(s.installers.length, 1);
        if (outcome.startsWith('existing') || outcome === 'success') {
          assert.equal(s.host.mode(), 'wsl');
          assert.equal(s.native.active(), false);
          assert.equal(s.opened.length, 1);
          assert.deepEqual(s.modes, outcome === 'success' ? ['elevate'] : []);
          if (outcome.startsWith('existing')) assert.deepEqual(s.offers, []);
          if (outcome !== 'existing-failure') {
            assert.ok(s.native.resolveBin());
            await s.reopen();
            assert.equal(s.installers.length, 1);
            assert.equal(s.host.mode(), 'wsl');
          }
          continue;
        }
        assert.deepEqual(s.offers, outcome === 'no-ask' ? [] : ['지금 켜기', '나중에']);
        assert.deepEqual(s.modes, outcome === 'later' || outcome === 'no-ask' ? [] : [outcome === 'attach' || outcome === 'incomplete-resume' ? 'attach' : 'elevate']);
        assert.equal(s.host.mode(), 'native');
        const health = await s.host.health();
        assert.ok(health.up);
        assert.deepEqual(s.opened, [health.baseUrl]);
        if (outcome === 'restart') {
          await s.reopen();
          assert.equal(s.installers.length, 1);
          assert.deepEqual(s.order, expected, 'resume must not repeat the native plan');
          assert.deepEqual(s.opened, [health.baseUrl, health.baseUrl]);
          assert.equal(s.host.mode(), 'native');
        }
        ctx.recorder.event('windows.wsl.add', { outcome, modes: s.modes, opened: s.opened });
      } finally { s.setup.dispose(); rmSync(s.root, { recursive: true, force: true }); }
    }
    return { ok: true };
  },
}];
