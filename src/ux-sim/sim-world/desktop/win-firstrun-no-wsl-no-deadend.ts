import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import windowsPolicy from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import type { SimWorldScenario } from '../types.js';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { PassThrough } from 'node:stream';
import { connectDaemon } from '../../../../apps/desktop/src/daemon-probe.js';
import { windowsState } from '../../../../apps/desktop/src/first-run-win.js';
import { chooseIncompleteWslSetup } from '../../../ui/windows-limited-mode.js';
import { loadWslPolicy } from '../../../cli/onboarding-wsl.js';
import { FirstRunSetup, firstRunPolicy, parseSetupAction, type SetupDeps } from '../../../../apps/desktop/src/first-run-setup.js';
import { createNativeHost, createWindowsFallbackHost, nativeFallbackPolicy, type Spawn, type WslHost } from '../../../../apps/desktop/src/first-run-win-native.js';

const SHIM = '@echo off\r\nrem elanous-wrapper\r\n"C:\\Users\\staff01\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function scene(failure: string, restartPending: boolean, hasPwsh: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'win-native-scene-'));
  const local = join(root, 'Local');
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const daemon = { up: false };
  const runtime = join(home, '.elanous', 'nexus', 'runtime.json');
  const shells = nativeFallbackPolicy().installShells;
  const pwsh = 'C:\\Tools\\PwSh.EXE';
  const installers: string[] = [];
  const spawnImpl = ((command: string, args: readonly string[]) => {
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const out = new PassThrough();
    Object.assign(child, { stdout: out, stderr: new PassThrough(), stdin: new PassThrough(), exitCode: null, kill: () => true, unref: () => undefined });
    const close = (code: number) => { out.end(); (child.stderr as PassThrough).end(); setTimeout(() => { child.exitCode = code; child.emit('close', code); }, 1); };
    setTimeout(() => {
      if (shells.some(shell => shell.toLowerCase() === win32.basename(command).toLowerCase())) {
        installers.push(command);
        mkdirSync(join(local, 'elanous', 'bin'), { recursive: true });
        writeFileSync(join(local, 'elanous', 'bin', 'elanous.cmd'), SHIM);
        writeFileSync(join(local, 'elanous', 'install.json'), '{"version":"0.4.16-dev.0","channel":"dev"}');
        close(0);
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
    policy: firstRunPolicy(), localAppData: local, home, env: { NODE_ENV: 'test', SystemRoot: 'C:\\Windows', LOCALAPPDATA: local }, spawnImpl, sleep: tick, isAlive: (pid) => daemon.up && pid === 777,
    which: name => hasPwsh && name === shells[0] ? pwsh : null,
    shellExists: path => hasPwsh && path === pwsh,
    installerText: () => "$bunVersion = '1.4.2'\n",
    fetchImpl: (async () => {
      if (!daemon.up) throw new Error('ECONNREFUSED');
      return new Response(JSON.stringify({ ok: true, nexusVersion: '0.4.16-dev.0', setupMode: true }));
    }) as unknown as typeof fetch,
  });
  const calls: string[] = [];
  const wsl = {
    detect: async () => windowsState(await connectDaemon({
      platform: 'win32', env: { ...process.env, ProgramFiles: local }, serviceQuery: async () => 1060, fileExists: () => false,
      wslExec: async () => { calls.push('wsl.exe'); return { code: null, stdout: Buffer.alloc(0) }; },
    }), restartPending),
    runKit: async () => {
      calls.push('UAC');
      if (failure === 'timeout') throw new Error('UAC timeout');
      return { ok: false, declined: failure === 'declined', restartPending: false, detail: failure };
    },
  } as unknown as WslHost;
  const host = createWindowsFallbackHost({ wsl, native, readCheck: () => null });
  return { host, calls, installers, done: () => rmSync(root, { recursive: true, force: true }) };
}

const html = readFileSync(join(import.meta.dir, '../../../../apps/desktop/src/setup.html'), 'utf8');

async function launch(lang: string, failure: string, restartPending = false, task: 'present' | 'missing' | 'denied' = 'present', hasPwsh = false) {
  const s = scene(failure, restartPending, hasPwsh);
  const taskName = 'ElanousSetupResume';
  let afterReboot = 0;
  const scheduled = new Map<string, () => void>();
  if (restartPending && task !== 'missing') scheduled.set(taskName, () => { afterReboot++; });
  const deletes: { argv: string[]; installs: number }[] = [];
  const opened: string[] = [];
  const actions: string[] = [];
  const { window } = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(w) {
      Object.defineProperty(w.navigator, 'language', { value: lang });
      w.open = url => { actions.push(String(url)); return null; };
    },
  });
  const deps: SetupDeps = {
    platform: 'win32', uid: 1000, windowsHost: s.host,
    ...(failure ? { flow: 'wsl' as const } : {}),
    wslPrecheck: async () => ({ ok: true, items: [], windows: null, minBuild: loadWslPolicy().installMinBuild }),
    detect: () => s.host.detect(),
    runKit: (run) => s.host.runKit(run),
    runCli: (args, opts) => s.host.runCli(args, opts),
    runDaemonHost: (command, args, opts) => s.host.runDaemonHost(command, args, opts),
    resolveBin: () => s.host.resolveBin(),
    isRegistered: () => true,
    health: () => s.host.health(),
    httpGet: async () => ({ status: 404, location: null, body: new Uint8Array() }),
    saveInstaller: () => 'C:\\unused',
    run: async (command, args, opts) => {
      deletes.push({ argv: [command, ...args], installs: s.installers.length });
      if (task === 'denied') return { code: 1, stdout: 'Access is denied.' };
      if (args[0] === '/Delete' && scheduled.delete(args[2]!)) return { code: 0, stdout: '' };
      opts.onLine?.('ERROR: The system cannot find the file specified.');
      return { code: 1, stdout: '' };
    },
    spawnSignIn: (bin, args, onLine) => s.host.spawnSignIn(bin, args, onLine, 60_000),
    openInPane: () => undefined,
    readConsent: () => ({ keys: 'no' }), writeConsent: () => {}, sleep: tick,
    openApp: url => { opened.push(url); },
  };
  const setup = new FirstRunSetup(deps);
  const page = window.document;
  const guide: string[] = [];
  try {
    // A real upgrade starts with a native daemon. Other failures exercise recovery on an empty PC.
    if (failure === 'declined') {
      const initial = new FirstRunSetup({ ...deps, flow: 'first-run', openApp: () => {} });
      await initial.start();
      assert.equal(initial.snapshot().finished, true);
      initial.dispose();
    }
    setup.onChange(view => {
      window.renderSetup(view);
      if (!page.getElementById('approval')!.hidden) guide.push(page.getElementById('ap-why')!.textContent!);
      if (view.wsl) queueMicrotask(() => setup.answerWsl('add'));
    });
    if (restartPending) {
      const choice = await chooseIncompleteWslSetup(lang, async () => ({ response: 1 }));
      assert.equal(choice, 'native');
      assert.equal((await s.host.detect()).kitMode, 'attach');
      await setup.start(undefined, lang, choice);
      assert.deepEqual(s.calls, [], 'INCOMPLETE-WSL-CHOOSE-NATIVE must skip the WSL kit');
      for (const resume of scheduled.values()) resume();
      assert.deepEqual({ deletes, afterReboot }, {
        deletes: [{ argv: ['schtasks.exe', '/Delete', '/TN', taskName, '/F'], installs: 0 }],
        afterReboot: task === 'denied' ? 1 : 0,
      }, 'INCOMPLETE-WSL-NATIVE-AFTER-REBOOT');
      const warning = lang === 'ko' ? '재부팅 후 WSL 설치가 재개될 수 있습니다' : 'WSL setup may resume after restart';
      const count = task === 'denied' ? 1 : 0;
      assert.equal(setup.logText().filter(line => line.includes(warning)).length, count);
      assert.equal(Array.from(page.querySelectorAll('#steps [data-step=kit] span')).filter(el => el.textContent?.includes(warning)).length, count);
    } else {
      await setup.start();
      assert.deepEqual(deletes, []);
    }
    const panel = page.querySelector('#approval:not([hidden]) .ap-note') ?? page.querySelector('#fix:not([hidden])');
    const buttons = Array.from(panel?.querySelectorAll<HTMLButtonElement>('button:not([hidden]):not([hidden] *)') ?? []);
    const labels = buttons.map(b => b.textContent);
    if (failure) {
      assert.deepEqual(s.calls, ['UAC']);
      assert.ok(guide.some(text => text.includes('WSL')));
      const button = buttons.find(b => b.textContent === (lang === 'ko' ? 'WSL 없이 계속' : 'Continue without WSL'));
      assert.ok(button, JSON.stringify({ failure, labels }));
      assert.ok(labels.includes(lang === 'ko' ? '다시 하기' : 'Try again'));
      button.click();
      const action = parseSetupAction(actions.at(-1)!);
      assert.equal(action?.action, 'continue-native');
      await setup.continueNative();
    }
    // The shared Windows PowerShell resolver now records the legacy fallback as its absolute executable.
    assert.deepEqual(s.installers, [hasPwsh ? 'C:\\Tools\\PwSh.EXE' : 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe']);
    return { guide, labels, calls: s.calls, opened, mode: s.host.mode(), steps: setup.snapshot().steps };
  } finally { setup.dispose(); window.close(); s.done(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-FIRSTRUN-NO-WSL-NO-DEADEND',
  title: 'Windows opens without WSL and can leave optional UAC setup',
  async run(ctx) {
    for (const lang of ['ko', 'en']) {
      for (const hasPwsh of [false, true]) {
        const fresh = await launch(lang, '', false, 'present', hasPwsh);
        assert.deepEqual(fresh.guide, []);
        assert.deepEqual(fresh.calls, []);
        assert.equal(fresh.opened.length, 1, JSON.stringify(fresh.steps));
        assert.equal(fresh.mode, 'native');
        ctx.recorder.event('windows.first-run', { lang, hasPwsh, opened: fresh.opened });
      }
      const incomplete = await launch(lang, '', true);
      await launch(lang, '', true, 'missing');
      await launch(lang, '', true, 'denied');
      ctx.recorder.event('INCOMPLETE-WSL-NATIVE-AFTER-REBOOT', { lang });
      const declined = await launch(lang, 'declined');
      for (const result of [incomplete, declined, await launch(lang, 'cancelled'), await launch(lang, 'timeout'), await launch(lang, 'failed')]) {
        assert.equal(result.opened.length, 1, JSON.stringify(result.steps));
        assert.equal(result.mode, 'native');
        ctx.recorder.event('windows.first-run', { lang, labels: result.labels, calls: result.calls, opened: result.opened });
      }
    }
    return { ok: true };
  },
}];
