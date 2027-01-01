// PS1-FILES-ONE-WRITER — Every PowerShell file the product writes begins with the mark that Windows needs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { embed } from '../../../../scripts/network-preflight-embed.js';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { executeVerifiedScriptOnPc } from '../../../rtcu/reversible-run.js';
import { findUnguardedPs1Writers, PS1_SCAN_ROOTS } from '../../../../test/lib/ps1-encoding-scan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PS1-FILES-ONE-WRITER',
    title: 'Every PowerShell file the product writes begins with the mark that Windows needs',
    async run(ctx) {
      const workDir = join(ctx.universeRoot, 'ps1-writer');
      mkdirSync(workDir, { recursive: true });

      // 1. Exclusive creation (W1) + single BOM + 0o600 mode
      const exclusivePath = join(workDir, 'exclusive.ps1');
      writePs1File(exclusivePath, 'Write-Output "홍길동"\r\n', 'wx', 0o600);
      const firstBytes = readFileSync(exclusivePath);
      assert.equal(firstBytes.subarray(0, 3).toString('hex'), 'efbbbf');
      assert.notEqual(firstBytes.subarray(3, 6).toString('hex'), 'efbbbf');
      if (process.platform !== 'win32') {
        assert.equal(statSync(exclusivePath).mode & 0o777, 0o600);
      }
      let threwOnExisting = false;
      try {
        writePs1File(exclusivePath, 'Write-Output "overwrite"\r\n', 'wx', 0o600);
      } catch {
        threwOnExisting = true;
      }
      assert.equal(threwOnExisting, true);
      assert.deepEqual(readFileSync(exclusivePath), firstBytes);

      // Existing BOM is not doubled
      const alreadyBomPath = join(workDir, 'already-bom.ps1');
      writePs1File(alreadyBomPath, '\uFEFFWrite-Output "다음"\n', 'w', 0o600);
      const alreadyBomBytes = readFileSync(alreadyBomPath);
      assert.equal(alreadyBomBytes.subarray(0, 3).toString('hex'), 'efbbbf');
      assert.notEqual(alreadyBomBytes.subarray(3, 6).toString('hex'), 'efbbbf');

      // 2. Undo runner writes task.ps1 through writePs1File with single BOM and 0o600 (W2)
      let observedUndoBom = '';
      let observedUndoNext = '';
      let observedUndoMode = -1;
      executeVerifiedScriptOnPc('\uFEFFWrite-Output "홍길동"\r\n', {
        pwsh: 'pwsh',
        spawn(_command, args) {
          const encoded = args[args.indexOf('-EncodedCommand') + 1] ?? '';
          const decoded = Buffer.from(encoded, 'base64').toString('utf16le');
          const match = /& '([^']+)'/.exec(decoded);
          assert.ok(match?.[1], `expected task.ps1 path in encoded command: ${decoded}`);
          const taskPath = match[1].replaceAll("''", "'");
          const taskBytes = readFileSync(taskPath);
          observedUndoBom = taskBytes.subarray(0, 3).toString('hex');
          observedUndoNext = taskBytes.subarray(3, 6).toString('hex');
          if (process.platform !== 'win32') observedUndoMode = statSync(taskPath).mode & 0o777;
          return { status: 0 };
        },
      });
      assert.equal(observedUndoBom, 'efbbbf');
      assert.notEqual(observedUndoNext, 'efbbbf');
      if (process.platform !== 'win32') assert.equal(observedUndoMode, 0o600);
      ctx.recorder.event('ps1.undo_runner', { bom: observedUndoBom, mode: observedUndoMode });

      // 3. Network preflight embed + screen guide route through writePs1File
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const yamlText = readFileSync(join(repoRoot, 'graphs/policies/network-preflight.yaml'), 'utf8');
      const preflightSrc = readFileSync(join(repoRoot, 'scripts/network-preflight.ps1'), 'utf8');
      const embedded = embed(preflightSrc, yamlText);
      const preflightOut = join(workDir, 'network-preflight.ps1');
      writePs1File(preflightOut, embedded);
      const preflightBytes = readFileSync(preflightOut);
      assert.equal(preflightBytes.subarray(0, 3).toString('hex'), 'efbbbf');
      assert.notEqual(preflightBytes.subarray(3, 6).toString('hex'), 'efbbbf');

      // 4. Encoding scanner catches bypasses in target dirs and ignores scenes/tests (W3)
      const bypass = "writeFileSync('out.ps1', data);";
      const synthetic: Record<string, string> = {
        'src/bypass.ts': bypass,
        'apps/desktop/src/bypass.ts': bypass,
        'apps/desktop/scripts/bypass.ts': bypass,
        'scripts/bypass.ts': bypass,
        'src/ux-sim/sim-world/supervisors/BYPASS.ts': bypass,
        'src/bypass.scene.ts': bypass,
        'src/bypass.test.ts': bypass,
        'apps/desktop/src/bypass.sim.test.ts': bypass,
      };
      const flagged = findUnguardedPs1Writers(Object.keys(synthetic), f => synthetic[f]!);
      assert.deepEqual(flagged, [
        'src/bypass.ts:1',
        'apps/desktop/src/bypass.ts:1',
        'apps/desktop/scripts/bypass.ts:1',
        'scripts/bypass.ts:1',
      ]);

      const listed = spawnSync('git', ['grep', '-ilz', '-F', '.ps1', '--', ...PS1_SCAN_ROOTS], {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      if (listed.status !== 0 && listed.status !== 1) {
        return simWorldFailure(`git grep failed (${listed.status}): ${listed.stderr}`, 'git grep failed');
      }
      const repoFiles = listed.stdout.split('\0').filter(Boolean);
      const repoUnexpected = findUnguardedPs1Writers(repoFiles, f => readFileSync(join(repoRoot, f), 'utf8'));
      assert.deepEqual(repoUnexpected, []);

      // 5. install.ps1 runs as a file, and piping with a leading BOM fails Invoke-Expression (documenting release-build exception)
      const pwshCheck = spawnSync('which', ['pwsh'], { encoding: 'utf8' });
      if (pwshCheck.status === 0) {
        const installSrc = readFileSync(join(repoRoot, 'scripts/install.ps1'), 'utf8').replace('__ELANOUS_BUN_VERSION__', '1.5.0');
        const installCopy = join(workDir, 'install-copy.ps1');
        writePs1File(installCopy, installSrc, 'w');
        const fileRun = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', installCopy, '-Help'], { encoding: 'utf8' });
        assert.equal(fileRun.status, 0, `install.ps1 -File -Help failed: ${fileRun.stderr}`);
        assert.ok(fileRun.stdout.includes('Usage: powershell -File scripts/install.ps1'));

        const pipeWithBom = spawnSync('pwsh', [
          '-NoProfile', '-NonInteractive', '-Command',
          '$s = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($env:ELANOUS_TEST_INSTALL_PS1)); Invoke-Expression $s',
        ], { encoding: 'utf8', env: { ...process.env, ELANOUS_TEST_INSTALL_PS1: installCopy } });
        assert.notEqual(pipeWithBom.status, 0);
        const pipeOut = `${pipeWithBom.stdout}\n${pipeWithBom.stderr}`;
        assert.ok(pipeOut.includes("An expression was expected after '('"), `unexpected pipe output: ${pipeOut}`);

        const parseWithoutBom = spawnSync('pwsh', [
          '-NoProfile', '-NonInteractive', '-Command',
          '$s = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($env:ELANOUS_TEST_INSTALL_PS1)); [void][scriptblock]::Create($s); Write-Output "PARSE_OK"',
        ], { encoding: 'utf8', env: { ...process.env, ELANOUS_TEST_INSTALL_PS1: join(repoRoot, 'scripts/install.ps1') } });
        assert.equal(parseWithoutBom.status, 0, `install.ps1 without BOM parse failed: ${parseWithoutBom.stderr}`);
        assert.ok(parseWithoutBom.stdout.includes('PARSE_OK'));
      }

      ctx.recorder.event('ps1.encoding.verified', {
        flaggedCount: flagged.length,
        repoUnexpectedCount: repoUnexpected.length,
      });
      return { ok: true };
    },
  },
];
