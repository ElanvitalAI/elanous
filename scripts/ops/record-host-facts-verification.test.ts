import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { focusedOutput, simulateHostFactsCommand } from '../../src/ux-sim/sim-world/machine-infra/rail-hosts-verification-record.js';
import { runRailVerificationCommand } from './rail-verification-evidence.js';
import { recordHostFactsVerification } from './record-host-facts-verification.js';

let dir: string;
let output: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rail-host-facts-'));
  output = join(dir, 'verification.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (argv: readonly string[]) => simulateHostFactsCommand(dir, argv);

test('records both commands and raw streams for all four scenes before returning PASS', () => {
  expect(recordHostFactsVerification(output, run)).toBe('PASS');
  const { records } = JSON.parse(readFileSync(output, 'utf8'));
  expect(records.map((r: { scenario: string }) => r.scenario)).toEqual([
    'HOSTFACTS-ROUTED', 'HOSTFACTS-MAINT-RESERVED', 'HOSTFACTS-LEDGER-FAULT', 'HOSTFACTS-ON-CHANGE',
  ]);
  for (const row of records) {
    expect(row.focusedTest.stderr).toBe(focusedOutput);
    expect(row.simKit.argv.at(-1)).toBe('machine-infra/' + row.scenario);
    expect(row.receipt.sourceHead).toBe('b'.repeat(40));
  }
});

test('an unwritable destination cannot return PASS', () => {
  writeFileSync(output, 'block directory creation');
  expect(() => recordHostFactsVerification(join(output, 'result.json'), run)).toThrow(/ENOTDIR/);
});

test('an unreadable SimKit result cannot return PASS despite zero command exits', () => {
  expect(() => recordHostFactsVerification(output, argv => {
    const result = run(argv);
    if (argv.at(-1) === 'machine-infra/HOSTFACTS-LEDGER-FAULT') rmSync(join(dir, 'HOSTFACTS-LEDGER-FAULT.json'));
    return result;
  })).toThrow(/ENOENT/);
  expect(existsSync(output)).toBe(false);
});

test('a short read after writing cannot replace the prior record or return PASS', () => {
  writeFileSync(output, 'prior');
  expect(() => recordHostFactsVerification(output, run, path =>
    path.endsWith('.tmp') ? '' : readFileSync(path, 'utf8'))).toThrow('read-back mismatch');
  expect(readFileSync(output, 'utf8')).toBe('prior');
});

test('failed focused command retains raw failure evidence and returns FAIL', () => {
  expect(recordHostFactsVerification(output, argv =>
    argv[1] === 'test' ? { ...run(argv), status: 1 } : run(argv))).toBe('FAIL');
  expect(JSON.parse(readFileSync(output, 'utf8')).records[0].focusedTest.status).toBe(1);
});

test('a failed engine in a readable result overrides a green summary and zero exit', () => {
  expect(recordHostFactsVerification(output, argv => {
    const result = run(argv);
    if (argv.at(-1) === 'machine-infra/HOSTFACTS-ROUTED') {
      const path = join(dir, 'HOSTFACTS-ROUTED.json');
      const receipt = JSON.parse(readFileSync(path, 'utf8'));
      receipt.runs[2].verdicts.graph = 'regression';
      writeFileSync(path, JSON.stringify(receipt));
    }
    return result;
  })).toBe('FAIL');
});

test('zero exit with missing raw focused results is recorded as FAIL', () => {
  expect(recordHostFactsVerification(output, argv =>
    argv[1] === 'test' ? { status: 0, stdout: '', stderr: '' } : run(argv))).toBe('FAIL');
  const { records } = JSON.parse(readFileSync(output, 'utf8'));
  expect(records[0].focusedTest).toMatchObject({ status: 0, stdout: '', stderr: '' });
  expect(records[0].ok).toBe(false);
});

for (const summary of ['bun test v1.4.2\n', '0 pass\n0 fail\nRan 0 tests across 1 file.\n',
  '0 pass\n3 skip\n0 fail\nRan 3 tests across 1 file.\n', '1 pass\n1 fail\nRan 2 tests across 1 file.\n']) {
  test('rejects zero exit with incomplete or unsuccessful Bun summary ' + JSON.stringify(summary), () => {
    expect(recordHostFactsVerification(output, argv =>
      argv[1] === 'test' ? { status: 0, stdout: '', stderr: summary } : run(argv))).toBe('FAIL');
  });
}

// Explicit integration run only. Requires a clean checkout and a private TMPDIR for SimKit receipts.
test.skipIf(process.env.RAIL_HOST_FACTS_INTEGRATION !== '1')('real commands: record, block write, remove raw receipt before read', () => {
  const execute = (argv: readonly string[]) => runRailVerificationCommand(process.cwd(), argv);
  expect(recordHostFactsVerification(output, execute)).toBe('PASS');
  const normal = JSON.parse(readFileSync(output, 'utf8'));
  expect(normal.records).toHaveLength(4);
  for (const row of normal.records) {
    expect(row.focusedTest.status).toBe(0);
    expect(row.simKit.status).toBe(0);
    expect(row.receipt.sourceHead).toBe(normal.head);
  }

  // The successful record is a regular file, so creating a child under it must fail.
  const blocked = join(output, 'blocked.json');
  expect(() => recordHostFactsVerification(blocked, execute)).toThrow(/ENOTDIR/);
  expect(existsSync(blocked)).toBe(false);

  const missing = join(dir, 'missing.json');
  let removed = '';
  expect(() => recordHostFactsVerification(missing, argv => {
    const result = execute(argv);
    if (argv.at(-1) === 'machine-infra/HOSTFACTS-ROUTED') {
      expect(result.status).toBe(0);
      removed = /^\s*receipt (.+)$/m.exec(result.stdout)![1]!.trim();
      expect(removed.startsWith(join(tmpdir(), 'simkit') + '/')).toBe(true);
      expect(JSON.parse(readFileSync(removed, 'utf8')).sourceHead).toBe(normal.head);
      rmSync(removed);
    }
    return result;
  })).toThrow(/ENOENT/);
  expect(removed).not.toBe('');
  expect(existsSync(removed)).toBe(false);
  expect(existsSync(missing)).toBe(false);
  console.log({ head: normal.head, normal: normal.verdict, blockedWrite: 'ENOTDIR', missingReceipt: removed,
    receiptExists: existsSync(removed), outputExists: existsSync(missing) });
}, 300_000);
