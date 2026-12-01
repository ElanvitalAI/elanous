// SIM-PUBLIC-PACKAGE (0.4.13 P1) — verifies @elanous/sim package contract,
// zero internal-path/HQ reference ratchet, and isolated empty-machine install -> init/run/watch/approve.
import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PUBLIC_SIM_PACKAGE_DIR,
  PUBLIC_SIM_VERBS,
  scanPublicSimPackageInternalRefs,
  stagePublicSimPackageInstall,
  verifyPublicSimPackageContract,
} from './public-package.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SIM-PUBLIC-PACKAGE — standalone @elanous/sim package, 4 verbs & zero internal-ref ratchet', () => {
  test('ratchet: packages/elanous-sim contains zero internal doc, PR, host, or HQ path references', () => {
    const contract = verifyPublicSimPackageContract();
    expect(contract.ok).toBe(true);
    expect(contract.issues).toEqual([]);
    expect(contract.packageName).toBe('@elanous/sim');
    expect(contract.refScan.ok).toBe(true);
    expect(contract.refScan.hits).toEqual([]);
    expect(contract.refScan.scannedFiles.length).not.toBe(0);
  });

  test('ratchet catches injected internal HQ workspace and host references in a staged copy', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'sim-pub-ratchet-'));
    temps.push(scratch);
    cpSync(PUBLIC_SIM_PACKAGE_DIR, scratch, { recursive: true });
    const badPath = join(scratch, 'leaked.txt');
    const badWorkspace = ['elanous', 'hq'].join('-');
    const badHost = ['mini', 'm5'].join('');
    writeFileSync(badPath, `internal: ${badWorkspace} on ${badHost}\n`, 'utf8');

    const scan = scanPublicSimPackageInternalRefs(scratch);
    expect(scan.ok).toBe(false);
    expect(scan.hits.map((h) => h.marker).includes('hq-workspace-ref')).toBe(true);
    expect(scan.hits.map((h) => h.marker).includes('internal-host-ref')).toBe(true);
  });

  test('empty-machine install runs all 4 verbs (init -> run -> watch -> approve -> re-run) outside repo', async () => {
    const emptyMachine = mkdtempSync(join(tmpdir(), 'sim-empty-machine-'));
    const projectDir = join(emptyMachine, 'my-agent-project');
    temps.push(emptyMachine);

    const staged = stagePublicSimPackageInstall(emptyMachine);
    expect(existsSync(staged.binPath)).toBe(true);
    expect(staged.fileCount).not.toBe(0);

    // Import the staged standalone CLI directly from the empty machine's node_modules (zero repo imports).
    const cliMod = await import(`${pathToFileURL(staged.binPath).href}?t=${Date.now()}`) as {
      PUBLIC_VERBS: readonly string[];
      runPublicSimCli: (argv: string[], opts?: { cwd?: string }) => { exitCode: number; payload?: Record<string, unknown>; error?: string };
    };
    expect([...cliMod.PUBLIC_VERBS]).toEqual([...PUBLIC_SIM_VERBS]);

    // 1) init
    const initRes = cliMod.runPublicSimCli(['init', '--dir', projectDir, '--agent', 'billing-bot'], { cwd: emptyMachine });
    expect(initRes.exitCode).toBe(0);
    const scenarioPath = join(projectDir, 'scenarios', 'billing-bot.json');
    const expectPath = join(projectDir, 'expect.json');
    expect(existsSync(scenarioPath)).toBe(true);
    expect(existsSync(expectPath)).toBe(true);

    // 2) run (initial unlisted-pass)
    const runDir = join(projectDir, '.sim-runs', 's1');
    const runRes = cliMod.runPublicSimCli(['run', scenarioPath, '--seed', '1', '--out', runDir, '--expect', expectPath], { cwd: projectDir });
    expect(runRes.exitCode).toBe(0);
    expect((runRes.payload?.summary as { verdict?: string })?.verdict).toBe('unlisted-pass');

    // 3) watch
    const watchRes = cliMod.runPublicSimCli(['watch', runDir], { cwd: projectDir });
    expect(watchRes.exitCode).toBe(0);
    expect((watchRes.payload?.events as unknown[])?.length).toBe(3); // 출처: scaffolded observe/heal/verify 3 steps

    // 4) approve fails closed without --yes, succeeds with --yes
    const deniedApprove = cliMod.runPublicSimCli(['approve', runDir, '--expect', expectPath], { cwd: projectDir });
    expect(deniedApprove.exitCode).toBe(2);

    const approveRes = cliMod.runPublicSimCli(['approve', runDir, '--expect', expectPath, '--yes'], { cwd: projectDir });
    expect(approveRes.exitCode).toBe(0);
    const savedExpect = JSON.parse(readFileSync(expectPath, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(savedExpect.entries['billing-bot-smoke']?.expect).toBe('green');

    // 5) re-run now resolves golden verdict === 'pass'
    const rerunRes = cliMod.runPublicSimCli(['run', scenarioPath, '--seed', '1', '--out', runDir, '--expect', expectPath], { cwd: projectDir });
    expect(rerunRes.exitCode).toBe(0);
    expect((rerunRes.payload?.summary as { verdict?: string })?.verdict).toBe('pass');
  });
});
