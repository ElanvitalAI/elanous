import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { runnerPolicy, runOnce } from '../../../land-graph/win-receipt-runner.js';

export const isMainArchive = (arg: string) => win32.basename(arg) === 'main.tar';

export type RunnerRemote = {
  remote(cmd: string, argv: string[]): { status: number | null; stdout: string; error?: NodeJS.ErrnoException };
  counts(): { cleanups: number; transfers: number };
  script(): string;
  locks(): Promise<{ reason: string }>[];
  setMode(next: string): void;
  marker(): string;
  hostHealth(): 'healthy' | 'reserved';
};

/** Fake scp/ssh host: archive checks, shared-module cleanup, and scripted evidence. */
export function fakeRunnerRemote(
  root: string,
  file: string,
  mainSha: string,
  args: () => Parameters<typeof runOnce>[0],
  junitCount?: (script: string, file: string) => number,
): RunnerRemote {
  const policy = runnerPolicy();
  let mode = 'pass';
  let cleanups = 0;
  let transfers = 0;
  let runnerScript = '';
  const locks: Promise<{ reason: string }>[] = [];
  const shared = join(root, 'shared_modules');
  const sourceDir = join(root, 'source');
  mkdirSync(shared);
  // ps1-encoding: not-ps1 shared directory sentinel
  writeFileSync(join(shared, 'marker'), 'preserved');
  return {
    counts: () => ({ cleanups, transfers }),
    script: () => runnerScript,
    locks: () => locks,
    setMode: next => { mode = next; },
    marker: () => readFileSync(join(shared, 'marker'), 'utf8'),
    hostHealth: () => mode === 'absent' ? 'reserved' : 'healthy',
    remote(cmd, argv) {
      const body = Buffer.from(argv.at(-1)!, 'base64').toString('utf16le');
      if (cmd === 'scp') {
        transfers++;
        locks.push(runOnce(args()));   // async runOnce takes its lock before the first await: a nested call answers «locked» at once
        const archive = argv.at(-3)!;
        const source = execFileSync('tar', ['-xOf', archive, file], { encoding: 'utf8' });
        assert.equal(source, 'export const device = true;');
        const entries = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' });
        assert(!entries.includes('assets/ignore') && !entries.includes('node_modules/ignore'));
        assert.equal(argv.some(isMainArchive), transfers === 1);
        const script = readFileSync(argv.at(-2)!, 'utf8');
        runnerScript = script;
        assert(script.includes('./src/platform/win-device.test.ts') && !script.includes('./src/platform/other.test.ts'));
        assert(script.includes('desktop/DEVICE') && script.includes('Junction') && script.includes(policy.bun_exe));
        assert(script.includes('--reporter=junit') && script.includes('--reporter-outfile=$xml'));
        assert(script.includes('Test-Path -LiteralPath $xml') && script.includes('Get-Content -LiteralPath $output'));
        assert(!script.includes('[regex]') && script.includes('@tests *> $null'));
        assert(script.includes('testsuite[@file]') && script.includes('.//testcase[not(skipped)]') && script.includes('//failure | //error') && script.includes('$r.byFile[$file]'));
        assert(script.includes('scene.mjs') && !script.includes('bin/elanous.mjs'));
        assert.equal(script.includes(mainSha), transfers === 1);
        for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'CODEX_HOME', 'TEMP', 'TMP']) assert(script.includes("'" + key + "'"));
        mkdirSync(sourceDir);
        symlinkSync(shared, join(sourceDir, 'node_modules'), 'junction');
      } else if (body.includes('.runner-sha')) {
        assert([policy.shared_modules, policy.bun_exe, policy.main_root].every(path => body.includes(path)));
        return { status: 0, stdout: mode.startsWith('missing:') ? mode.split(':')[1]! : transfers ? mainSha : '' };
      } else if (body.includes('Remove-Item')) {
        const unlink = body.indexOf('[IO.Directory]::Delete(');
        assert(unlink >= 0 && unlink < body.indexOf('Remove-Item') && !body.includes(policy.shared_modules));
        unlinkSync(join(sourceDir, 'node_modules'));
        rmSync(sourceDir, { recursive: true });
        cleanups++;
      } else if (body.includes('run.ps1')) {
        if (mode === 'ssh') return { status: 255, stdout: 'secret username' };
        if (mode === 'timeout') return { status: null, stdout: 'secret username', error: Object.assign(new Error(), { code: 'ETIMEDOUT' }) };
        if (mode === 'mixed-skip') return { status: 0, stdout: JSON.stringify({
          pass: 1, fail: 0, green: 1, red: 0,
          byFile: { 'src/platform/win-device.test.ts': 1, 'src/platform/win-extra-0.test.ts': junitCount?.(runnerScript, 'src/platform/win-extra-0.test.ts') ?? 0 },
        }) };
        const pass = mode === 'pass' && junitCount ? junitCount(runnerScript, 'src/platform/win-device.test.ts') : 3;
        return { status: 0, stdout: JSON.stringify({
          byFile: { 'src/platform/win-device.test.ts': mode === 'fail' ? 4 : pass },
          pass, fail: mode === 'fail' ? 1 : 0, green: 1, red: 0, log: 'secret username',
        }) };
      }
      return { status: 0, stdout: '' };
    },
  };
}
