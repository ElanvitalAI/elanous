import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simCli } from '../../in-process-cli.js';

test('host facts scene runs when the inherited temporary directory is protected', () => {
  return (async () => {
  const protectedTemp = mkdtempSync(join(tmpdir(), 'guardian-protected-temp-'));
  const home = mkdtempSync(join(tmpdir(), 'guardian-home-'));
  try {
    const result = await simCli(['sim', 'run',
      'guardian/IMMUNE-GUARDIAN-HOST-FACTS-FRESH', '--cell', 'IMMUNE-GUARDIAN-HOST-FACTS-FRESH', '--seeds', '1'], {
      mode: 'spawn', injectTestFlag: false, allowPaths: [['sim', 'run']],
      timeoutMs: 110_000, // 출처: #59362 — leave the 120s test deadline time for child cleanup.
      env: { HOME: home, TMPDIR: protectedTemp, ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS: protectedTemp },
    });
    const run = { ...result, status: result.exitCode };
    expect({ status: run.status, output: `${run.stdout}\n${run.stderr}` }).toMatchObject({ status: 0, output: expect.stringContaining('GREEN guardian:') });
  } finally {
    rmSync(protectedTemp, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
  })();
}, 120_000);

test('concurrent guardian runs with a protected temp directory use separate isolations', async () => {
  const protectedTemp = mkdtempSync(join(tmpdir(), 'guardian-concurrent-temp-'));
  const home = mkdtempSync(join(tmpdir(), 'guardian-concurrent-home-'));
  try {
    const run = () => simCli(['sim', 'run',
      'guardian/IMMUNE-GUARDIAN-HOST-FACTS-FRESH', '--cell', 'IMMUNE-GUARDIAN-HOST-FACTS-FRESH', '--seeds', '1', '--json'], {
      mode: 'spawn', injectTestFlag: false, allowPaths: [['sim', 'run']],
      timeoutMs: 110_000,
      env: { HOME: home, TMPDIR: protectedTemp, ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS: protectedTemp },
    });
    const results = await Promise.all([run(), run()]);
    expect(results.map((result) => result.exitCode)).toEqual([0, 0]);
    const receipts = results.map((result) => JSON.parse(result.stdout));
    expect(receipts.map((receipt) => receipt.verdict)).toEqual(['green', 'green']);
    expect(receipts.every((receipt) => typeof receipt.receiptPath === 'string' && receipt.receiptPath.length > 0)).toBe(true);
    expect(receipts[0].receiptPath).not.toBe(receipts[1].receiptPath);
  } finally {
    rmSync(protectedTemp, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);

test('a protected system fallback fails closed even for JSON output', () => {
  return (async () => {
  const protectedTemp = mkdtempSync(join(tmpdir(), 'guardian-protected-temp-'));
  const home = mkdtempSync(join(tmpdir(), 'guardian-home-'));
  // The whole system temp tree is protected in this case, so the CLI state must be outside it.
  const alternateState = mkdtempSync(join(process.platform === 'linux' ? '/dev/shm' : homedir(), 'guardian-state-'));
  try {
    const env = { ...process.env };
    delete env.TMPDIR;
    delete env.TMP;
    delete env.TEMP;
    const systemTemp = spawnSync(process.execPath, ['-e', "process.stdout.write(require('node:os').tmpdir())"], { env, encoding: 'utf8' });
    expect(systemTemp.status).toBe(0);
    const result = await simCli(['sim', 'run',
      'guardian/IMMUNE-GUARDIAN-HOST-FACTS-FRESH', '--json'], {
      mode: 'spawn', stateRoot: alternateState, injectTestFlag: false, allowPaths: [['sim', 'run']],
      timeoutMs: 110_000, // 출처: #59362 — leave the 120s test deadline time for child cleanup.
      env: { HOME: home, TMPDIR: protectedTemp, ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS: [protectedTemp, systemTemp.stdout.trim()].join(delimiter) },
    });
    const run = { ...result, status: result.exitCode };
    if (run.status !== 2) console.error('Unexpected CLI failure:', run.stderr);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('no safe temporary directory outside the operational instance');
  } finally {
    rmSync(protectedTemp, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(alternateState, { recursive: true, force: true });
  }
  })();
}, 120_000);
