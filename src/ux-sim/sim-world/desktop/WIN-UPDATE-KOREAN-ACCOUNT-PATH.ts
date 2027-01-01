// WIN-UPDATE-KOREAN-ACCOUNT-PATH — `eln update` with the app open under a Korean Windows account name.
//
// S: measured 12-24 on a real PC: the update stopped with «image path mismatch», the path unreadable, and changed nothing. With
//    that repaired it stopped with «start time mismatch (91712ms skew)»: the service had needed 91 s to load.
// Q: is the running service of this installation known, and another program with that number still left alone?
// A: a Korean Windows PowerShell answers in its own code page unless the command asks for UTF-8 first; the command does.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWindowsStopProbe, loadWinUpdateFileLockPolicy, runUpdateForInstallation, windowsProcessIdentityCommand } from '../../../cli/self-update.js';
import type { SimWorldScenario } from '../types.js';

const STARTED = '2026-12-24T02:20:00.000Z';
const CP949_NAME = Buffer.from([0xc8, 0xab, 0xb1, 0xe6, 0xb5, 0xbf]); // 홍길동 in the code page of a Korean Windows
const bun = (home: string) => `C:\\Users\\${home}\\AppData\\Local\\elanous\\runtime\\bun\\1.5.0\\bun.exe`;

/** What Windows PowerShell 5.1 on that PC writes, read the way the updater reads it. */
function answer(command: string, path: string): { executablePath: string } {
  const [head, tail] = JSON.stringify({ executablePath: path }).split('홍길동') as [string, string];
  const utf8 = /^\[Console\]::OutputEncoding = \[Text\.UTF8Encoding\]/.test(command);
  return JSON.parse(Buffer.concat([Buffer.from(head), utf8 ? Buffer.from('홍길동') : CP949_NAME, Buffer.from(tail)]).toString('utf8')) as { executablePath: string };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'WIN-UPDATE-KOREAN-ACCOUNT-PATH',
  title: 'The running service is known under a Korean Windows account folder',
  run: async (ctx) => {
    const root = mkdtempSync(join(tmpdir(), 'eln-win-korean-path-'));
    try {
      const runtimeJson = join(root, 'runtime.json');
      // ps1-encoding: not-ps1 daemon runtime JSON
      writeFileSync(runtimeJson, JSON.stringify({ pid: 2544, startedAt: STARTED }));
      const state = (command: string, path: string, beganMsBefore = 0) => createWindowsStopProbe({
        prefix: root, policy: loadWinUpdateFileLockPolicy(), runtimePaths: [runtimeJson], expectedBunPaths: [bun('홍길동')], isPidAlive: () => true,
        inspectProcess: () => ({ ...answer(command, path), startedAtMs: Date.parse(STARTED) - beganMsBefore }),
      }).probeState!().kind;
      // Exercise the product's shim-based path discovery, rather than supplying its expected path.
      // This remains a probe-level check; the full default update path requires a Windows host.
      const discoveryPrefix = join(root, 'Users', '홍길동', 'Elanous');
      mkdirSync(join(discoveryPrefix, 'bin'), { recursive: true });
      writeFileSync(join(discoveryPrefix, 'bin', 'elanous.cmd'), `@echo off\r\n"%USERPROFILE%\\AppData\\Local\\elanous\\runtime\\bun\\1.5.0\\bun.exe" %*\r\n`);
      const discovered = createWindowsStopProbe({
        prefix: discoveryPrefix, policy: loadWinUpdateFileLockPolicy(), runtimePaths: [runtimeJson],
        shell: { env: { USERPROFILE: 'C:\\Users\\홍길동' } }, isPidAlive: () => true,
        inspectProcess: () => ({ executablePath: bun('홍길동'), startedAtMs: Date.parse(STARTED) }),
      }).probeState!();
      if (discovered.kind !== 'owned') return { ok: false, reason: 'korean-shim-discovery', diff: `expected owned from Korean account shim, observed ${JSON.stringify(discovered)}` };
      const command = windowsProcessIdentityCommand(2544);
      const seen = {
        own: state(command, bun('홍길동')),
        /** first start after an install: 91 s of loading before the service writes its start time */
        ownAfterASlowStart: state(command, bun('홍길동'), 91_712),
        tookOverTheNumberLater: state(command, bun('홍길동'), -60_000),
        tookOverTheNumberAtOnce: state(command, bun('홍길동'), -1_000),
        otherProgram: state(command, 'C:\\Users\\홍길동\\other\\bun.exe'),
        ownWithoutTheFirstStatement: state(command.replace(/^\[Console\][^;]+; /, ''), bun('홍길동')),
      };
      // Exercise the actual update and its default PowerShell identity reader. On this non-Windows host the
      // executable is a 5.1 boundary double: it emits CP949 unless the *received command* requests UTF-8.
      const ps = `C:\\korean-scene-${process.pid}\\powershell.exe`;
      const psFile = join(root, ps);
      writeFileSync(psFile, `#!/usr/bin/python3
import json, os, sys
command = sys.argv[-1]
text = json.dumps({'executablePath': os.environ['SCENE_IMAGE'], 'startedAtUtc': os.environ['SCENE_STARTED']}, ensure_ascii=False)
sys.stdout.buffer.write(text.encode('utf-8' if command.startswith('[Console]::OutputEncoding = [Text.UTF8Encoding]') else 'cp949'))
`);
      chmodSync(psFile, 0o755);
      const savedPath = process.env.PATH;
      const savedImage = process.env.SCENE_IMAGE;
      const savedStarted = process.env.SCENE_STARTED;
      process.env.PATH = `${root}:${savedPath ?? ''}`;
      process.env.SCENE_STARTED = STARTED;
      const flows: Record<string, unknown> = {};
      try {
        for (const which of ['owned', 'other'] as const) {
          const prefix = join(root, 'Users', '홍길동', which, 'Elanous');
          const oldDir = join(prefix, 'versions', '0.4.17', 'node_modules', 'elanous');
          mkdirSync(oldDir, { recursive: true });
          const installJson = join(prefix, 'install.json');
          const original = JSON.stringify({ version: '0.4.17', versionDir: 'versions/0.4.17', source: 'https://example.invalid/releases/download/v0.4.17/elanous.tgz' });
          writeFileSync(installJson, original);
          process.env.SCENE_IMAGE = which === 'owned' ? bun('홍길동') : 'C:\\Users\\홍길동\\other\\bun.exe';
          let alive = true;
          const killed: number[] = [];
          let installs = 0;
          const probe = createWindowsStopProbe({
            prefix, policy: loadWinUpdateFileLockPolicy(), runtimePaths: [runtimeJson], expectedBunPaths: [bun('홍길동')],
            isPidAlive: () => alive, killPid: pid => { killed.push(pid); alive = false; },
            shell: { env: { PATH: `C:\\korean-scene-${process.pid}` }, existsSync: p => p === ps },
          });
          const result = await runUpdateForInstallation({ version: '0.4.18' }, {
            cliRoot: oldDir,
            release: {
              os: 'win32', serviceHoldDir: join(root, 'hold', which),
              shell: { env: { PATH: `C:\\korean-scene-${process.pid}` }, existsSync: p => p === ps },
              out: { log() {}, error() {} }, kickDocsIndex() {}, kickDoctorUpgrade() {},
              listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }), isReleaseRunActive: () => false,
              fetchInstaller: async () => '# installer', wait: async () => {}, windowsStop: probe,
              pruneVersions: () => ({ removed: [], kept: [] }),
              run: () => { installs++; writeFileSync(installJson, JSON.stringify({ version: '0.4.18', versionDir: 'versions/0.4.18' })); return { status: 0, stderr: '', stdout: '' }; },
            },
          });
          flows[which] = { exitCode: result.exitCode, reason: result.reason, killed, alive, installs, install: readFileSync(installJson, 'utf8') };
          const expected = which === 'owned'
            ? result.exitCode === 0 && result.installedVersion === '0.4.18' && !alive && killed.join(',') === '2544' && installs === 1 && readFileSync(installJson, 'utf8') !== original
            : result.exitCode === 1 && result.reason.includes('image path mismatch') && alive && killed.length === 0 && installs === 0 && readFileSync(installJson, 'utf8') === original;
          if (!expected) return { ok: false, reason: 'update-flow-mismatch', diff: `${which}: expected ${which === 'owned' ? 'stop and update to 0.4.18' : 'no stop and no changes'}, observed ${JSON.stringify(flows[which])}` };
        }
      } finally {
        if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
        if (savedImage === undefined) delete process.env.SCENE_IMAGE; else process.env.SCENE_IMAGE = savedImage;
        if (savedStarted === undefined) delete process.env.SCENE_STARTED; else process.env.SCENE_STARTED = savedStarted;
      }
      ctx.recorder.event('win-update-korean-account-path-flow', flows);
      ctx.recorder.event('win-update-korean-account-path', seen);
      return seen.own === 'owned' && seen.ownAfterASlowStart === 'owned' && seen.tookOverTheNumberLater === 'uncertain' && seen.tookOverTheNumberAtOnce === 'uncertain'
        && seen.otherProgram === 'uncertain' && seen.ownWithoutTheFirstStatement === 'uncertain'
        ? { ok: true } : { ok: false, reason: 'service-not-known', diff: JSON.stringify(seen) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
