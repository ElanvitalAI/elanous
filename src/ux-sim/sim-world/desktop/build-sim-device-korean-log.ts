import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';

// The process is faked at the log-file boundary; the desktop host reads and emits the real messages.
export async function checkMixedSetupLog(universeRoot: string): Promise<{ failed: boolean; harnessOutput: string; messages: string[] }> {
  const root = mkdtempSync(join(universeRoot, 'korean-log-'));
  try {
    const dir = join(root, 'Elanous', 'setup-kit');
    mkdirSync(dir, { recursive: true });
    const lines: string[] = [];
    const host = createWindowsHost({
      policy: firstRunPolicy(), localAppData: root, locale: 'ko-KR', sleep: async () => {},
      launchKit: async () => {
        const oldLine = Buffer.from([0xc1, 0xd8, 0xba, 0xf1, 0x20, 0xbf, 0xcf, 0xb7, 0xe1]);
        writeFileSync(join(dir, 'setup.log'), Buffer.concat([Buffer.from('설치 실패\r\n'), oldLine, Buffer.from('\r\n')]));
        return { code: 1, declined: false };
      },
    });
    const result = await host.runKit({ mode: 'user', onLine: line => lines.push(line), onProgress: () => {} });
    assert.equal(result.ok, false);
    assert.deepEqual(lines, ['설치 실패', '준비 완료']);

    // Play a failed PowerShell 7 setup with the real script and a fake native process emitting CP949 and UTF-8.
    const played: string[] = [];
    let harnessStatus: number | null | undefined;
    let harnessOutput = '';
    const kit = join(process.cwd(), 'scripts', 'windows-setup.ps1');
    const harness = join(process.cwd(), 'scripts', 'windows-setup-pwsh.test.ps1');
    const playedHost = createWindowsHost({
      policy: firstRunPolicy(), localAppData: root, locale: 'ko-KR', sleep: async () => {},
      launchKit: async () => {
        const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
        const run = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-File', harness, '-KitPath', kit], {
          encoding: 'utf8', env: { ...process.env, TMPDIR: root, TMP: root, TEMP: root, ELANOUS_SIM_SETUP_LOG: join(dir, 'setup.log') },
        });
        harnessStatus = run.status;
        harnessOutput = `${run.stdout}\n${run.stderr}`;
        return { code: 1, declined: false };
      },
    });
    const playedResult = await playedHost.runKit({ mode: 'user', onLine: line => played.push(line), onProgress: () => {} });
    assert.equal(harnessStatus, 0, `PowerShell setup harness: ${harnessOutput}`);
    assert.ok(harnessOutput.includes('ok winget-fails-twice'));
    const messages = played.map(line => line.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, ''));
    assert.equal(messages.filter(line => line === '준비 완료').length, 2);
    assert.equal(messages.filter(line => line === '설치 실패').length, 2);
    return { failed: !playedResult.ok, harnessOutput, messages };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
