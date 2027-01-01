import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { PassThrough } from 'node:stream';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { createNativeHost, nativeFallbackPolicy, type Spawn } from '../../../../apps/desktop/src/first-run-win-native.js';
import type { SimWorldScenario } from '../types.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import bunPin from '../../../../.bun-version' with { type: 'text' };
import bunPinText from '../../../../.bun-version' with { type: 'text' };

const installerLines = [
  'Installed elanous 0.4.16 at C:\\테스트\\bin\\elanous.cmd',
  'ELN command: C:\\테스트\\bin\\eln.cmd',
  'ELN available on current PATH: True',
  'Install summary: bootstrapped: bun; missing: none',
  'Next:',
];

async function install(mode: 'present' | 'missing' | 'blocked', lines = installerLines, startupDiagnostics: string[] = []) {
  const home = mkdtempSync(join(tmpdir(), 'win-native-install-'));
  // This scene exercises installer progress with the pinned runtime already present, not repair mirrors.
  {
    const runtime = join(home, 'Elanous', 'runtime', 'bun', bunPinText.trim());
    assert.equal(runtime, join(home, 'Elanous', 'runtime', 'bun', bunPin.trim()));
  }
  // This scenario exercises installer output, not the external Bun remedy catalog.
  const runtime = join(home, 'Elanous', 'runtime', 'bun', bunPin.trim());
  mkdirSync(runtime, { recursive: true });
  // ps1-encoding: not-ps1 fixture bun.exe executable
  writeFileSync(join(runtime, 'bun.exe'), 'fixture');
  const commands: string[] = [];
  const progress: number[] = [];
  const atLine: number[] = [];
  const atTick: number[] = [];
  const logs: string[] = [];
  let now = 0;
  let tick: (() => void) | undefined;
  let clockInterval = 0;
  let daemonUp = false;
  const bun = 'C:\\runtime\\bun.exe';
  const spawnImpl = ((command: string, args: string[]) => {
    if (command === bun) {
      assert.deepEqual(args.slice(1), ['nexus', 'run']);
      const runtimeDir = join(home, '.elanous', 'nexus');
      mkdirSync(runtimeDir, { recursive: true });
      // ps1-encoding: not-ps1 daemon runtime JSON
      writeFileSync(join(runtimeDir, 'runtime.json'), JSON.stringify({ pid: 42, httpHost: '127.0.0.1', httpPort: DEFAULT_NEXUS_HTTP_PORT }));
      daemonUp = true;
      return Object.assign(new EventEmitter(), { unref() {} });
    }
    const [streaming, legacy] = nativeFallbackPolicy().installShells;
    const shell = win32.basename(command).toLowerCase();
    const isStreaming = shell === streaming.toLowerCase();
    const isLegacy = shell === legacy.toLowerCase();
    assert.ok(isStreaming || isLegacy, command);
    commands.push(shell);
    assert.deepEqual(args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-NonInteractive', '-File',
      join(home, 'Elanous', 'native', 'install.ps1'), '-Source', join(home, 'elanous.tgz')]);
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdout, stderr });
    queueMicrotask(() => {
      if (isLegacy && mode === 'blocked') {
        for (let i = 0; i < 12; i += 1) {
          now += clockInterval;
          tick?.();
          atTick.push(progress.at(-1)!);
        }
      } else {
        now += isStreaming && mode === 'blocked' ? 1 : 60_000;
        if (isLegacy) tick?.();
      }
      if (isStreaming && mode === 'blocked') {
        stderr.write('PSSecurityException: running scripts is disabled\r\n');
        atLine.push(progress.at(-1)!);
      } else if (isStreaming) {
        for (const line of startupDiagnostics) {
          stderr.write(line + '\r\n');
          atLine.push(progress.at(-1)!);
        }
        for (const line of lines) {
          const bytes = Buffer.from(line + '\r\n', 'utf8');
          const split = bytes.findIndex((byte) => byte > 127) + 1;
          stdout.write(bytes.subarray(0, split));
          stdout.write(bytes.subarray(split));
          tick?.();
          atLine.push(progress.at(-1)!);
        }
        const bin = join(home, 'elanous', 'bin');
        mkdirSync(bin, { recursive: true });
        // ps1-encoding: not-ps1 batch CLI shim
        writeFileSync(join(bin, 'elanous.cmd'), `rem elanous-wrapper\r\n"${bun}" "%~dp0..\\current\\bin\\elanous.mjs" %*\r\n`);
        // ps1-encoding: not-ps1 install metadata JSON
        writeFileSync(join(home, 'elanous', 'install.json'), '{"version":"0.4.16","channel":"stable"}');
      }
      stdout.end();
      stderr.end();
      setImmediate(() => child.emit('close', isStreaming && mode === 'present' ? 0 : 1));
    });
    return child;
  }) as unknown as Spawn;
  try {
    const deps = {
      policy: firstRunPolicy(), localAppData: home, home, spawnImpl,
      env: { ...process.env, ProgramFiles: '', LOCALAPPDATA: home },
      installerText: () => '# fixture',
      isAlive: (pid: number) => daemonUp && pid === 42,
      sleep: async () => {},
      fetchImpl: (() => Promise.resolve(new Response(
        JSON.stringify({ ok: true, nexusVersion: '0.4.16', setupMode: false }),
      ))) as unknown as typeof fetch,
      which: (name: string) => mode === 'missing' ? null : name,
      shellExists: () => false,
      installClock: {
        now: () => now,
        every: (fn: () => void, ms: number) => { clockInterval = ms; tick = fn; return () => { tick = undefined; }; },
      },
    };
    const result = await createNativeHost(deps).install({
      mode: 'user',
      cliPackage: { version: '0.4.16', installer: '', tarball: join(home, 'elanous.tgz') },
      onLine: (line) => logs.push(line),
      onProgress: (value) => progress.push(value),
    }, []);
    return { commands, progress, atLine, atTick, logs, result };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-INSTALL-PWSH7',
    title: 'PowerShell 7 advances Windows installation on each UTF-8 installer line',
    async run(ctx) {
      const r = await install('present');
      assert.deepEqual(r.commands, ['pwsh.exe']);
      assert.deepEqual(r.atLine, [75, 80, 84, 88, 90]);
      assert.deepEqual(r.logs, [...installerLines, '[setup] native: Elanous 0.4.16 installed on Windows (WSL: not used)']);
      assert.deepEqual(r.progress, [5, 75, 80, 84, 88, 90, 95]);
      assert.equal(r.result.native, true);
      const startupDiagnostics = ['설치 준비', 'Checking the package', 'Checking the destination'];
      const startup = await install('present', installerLines, startupDiagnostics);
      assert.deepEqual(startup.commands, ['pwsh.exe']);
      assert.deepEqual(startup.atLine, [15, 21, 25, 75, 80, 84, 88, 90]);
      assert.deepEqual(startup.progress, [5, ...startup.atLine, 95]);
      assert.deepEqual(startup.logs.slice(0, startupDiagnostics.length), startupDiagnostics);
      assert.equal(startup.result.native, true);
      ctx.recorder.event('native.install.pwsh7.startup', { progress: startup.atLine.slice(0, startupDiagnostics.length) });
      const ordinaryLineCount = 10_000;
      const bandLines = [
        installerLines[0]!, installerLines[0]!,
        ...Array<string>(ordinaryLineCount).fill('일반 설치 줄'), ...installerLines.slice(1),
      ];
      const band = await install('present', bandLines);
      const nextStageIndex = ordinaryLineCount + 2;
      const [start, ...inside] = band.atLine.slice(0, nextStageIndex);
      assert.equal(start, 75);
      assert.equal(inside.length, ordinaryLineCount + 1);
      for (const [index, value] of inside.entries()) {
        assert(value > band.atLine[index]! && value < 80, `line ${index + 1}: ${band.atLine[index]} → ${value}`);
      }
      assert.deepEqual(inside.slice(0, 2), [76.25, 77]);
      assert.deepEqual(band.atLine.slice(nextStageIndex), [80, 84, 88, 90]);
      assert.deepEqual(band.progress, [5, ...band.atLine, 95]);
      ctx.recorder.event('native.install.pwsh7.band', { ordinaryLineCount, start, last: inside.at(-1), boundary: band.atLine[nextStageIndex] });
      ctx.recorder.event('native.install.pwsh7', { progress: r.progress, lines: r.logs });
      return { ok: true };
    },
  },
  {
    id: 'WIN-NATIVE-INSTALL-PWSH7-EDGES',
    title: 'PowerShell 5.1 keeps clock progress and retries a blocked pwsh once',
    async run(ctx) {
      const missing = await install('missing');
      assert.deepEqual(missing.commands, ['powershell.exe']);
      assert.deepEqual(missing.progress, [5, 15]);
      const blocked = await install('blocked');
      assert.deepEqual(blocked.commands, ['pwsh.exe', 'powershell.exe']);
      assert.deepEqual(blocked.atLine, [15]);
      assert.equal(blocked.atTick.length, 12);
      for (const [index, value] of blocked.atTick.entries()) {
        const previous = blocked.atTick[index - 1] ?? 15;
        assert(value > previous && value < 45, `fallback tick ${index + 1}: ${previous} → ${value}`);
      }
      assert.deepEqual(blocked.progress, [5, 15, ...blocked.atTick]);
      assert.deepEqual(blocked.logs, [
        'PSSecurityException: running scripts is disabled',
        '[setup] native installer: pwsh.exe failed at startup (exit 1); retrying with powershell.exe',
      ]);
      assert.match(blocked.result.detail ?? '', /stopped \(exit 1\)/);
      ctx.recorder.event('native.install.fallback', { commands: blocked.commands, progress: blocked.progress });
      return { ok: true };
    },
  },
];
