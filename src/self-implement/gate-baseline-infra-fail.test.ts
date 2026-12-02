import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  allowsBaselineOnlyFailure,
  buildGateBaselineReport,
  classifyBaselineProcess,
  formatGateBaselineNote,
  isBaselineIsolatedPtyTestFile,
  mergeBaselineRuns,
} from './gate-baseline.js';
import { runSelfGateCli } from './gate-cli.js';

function makePreexistingFailures(count: number): string {
  const lines = ['src/els/darwin-suite.test.ts:'];
  for (let i = 1; i <= count; i += 1) {
    lines.push(`error: darwin failure ${i}`);
    lines.push(`(fail) darwin case ${i} [10ms]`);
  }
  return lines.join('\n');
}

describe('GATE-BASELINE-INFRA-FAIL ① — per-test timeout & PTY baseline isolation', () => {
  test('one timed-out PTY test in baseline does not turn 51 preexisting failures into infrastructure-failure', () => {
    const preexistingCount = 51;
    const preexistingBlock = makePreexistingFailures(preexistingCount);
    const baselineStdout = [
      'src/els/agent-status-pty.test.ts:',
      'error: Test "renders 80x24 status" timed out after 5000ms',
      '(fail) renders 80x24 status [5002ms]',
      '^ this test timed out after 5000ms.',
      preexistingBlock,
      '',
      '52 fail',
    ].join('\n');

    const baseline = classifyBaselineProcess({ status: 1, stdout: baselineStdout, stderr: '' });
    expect(baseline.status).toBe('test-fail');
    expect(baseline.unknownReason).toBeUndefined();
    expect(baseline.timedOutFiles).toEqual(['src/els/agent-status-pty.test.ts']);

    // Case A: candidate reproduces only the 51 preexisting failures -> rc=0 eligible.
    const cleanReport = buildGateBaselineReport(`${preexistingBlock}\n\n51 fail`, baseline);
    expect(cleanReport.baselineStatus).toBe('test-fail');
    expect(cleanReport.introduced).toBe(0);
    expect(cleanReport.preexisting).toBe(preexistingCount);
    expect(cleanReport.unknown).toBe(0);
    expect(allowsBaselineOnlyFailure(cleanReport)).toBe(true);
    expect(formatGateBaselineNote(cleanReport, 0)).toContain('[gate-baseline] introduced=0, preexisting=51, unknown=0');

    // Case B: candidate has 51 preexisting + 1 non-timeout failure in the timed-out PTY file + 1 real regression.
    const mixedCandidate = [
      preexistingBlock,
      'src/els/agent-status-pty.test.ts:',
      'error: expected 80x24 screen',
      '(fail) renders 80x24 status [120ms]',
      'src/self-implement/new-reg.test.ts:',
      'error: expected 1 to be 2',
      '(fail) introduced regression [3ms]',
      '',
      '53 fail',
    ].join('\n');
    const mixedReport = buildGateBaselineReport(mixedCandidate, baseline);
    expect(mixedReport.introduced).toBe(1);
    expect(mixedReport.preexisting).toBe(preexistingCount);
    expect(mixedReport.unknown).toBe(1);
    expect(mixedReport.failures.find((f) => f.file === 'src/els/agent-status-pty.test.ts')).toMatchObject({
      attribution: 'unknown',
      baselinePresence: 'unknown',
      unknownReason: 'baseline-timeout',
    });
    expect(mixedReport.failures.find((f) => f.file === 'src/self-implement/new-reg.test.ts')).toMatchObject({
      attribution: 'introduced',
    });
  });

  test('passed test inside a timed-out baseline file still catches an introduced regression', () => {
    const baseline = {
      status: 'test-fail' as const,
      output: 'src/els/agent-status-pty.test.ts:\n(pass) fast check [4ms]\n1 pass',
      log: 'per-test timeout isolated',
      timedOutFiles: ['src/els/agent-status-pty.test.ts'],
      passedTestEvidence: {
        status: 'available' as const,
        tests: [{ file: 'src/els/agent-status-pty.test.ts', name: 'src/els/agent-status-pty.test.ts > fast check' }],
      },
    };
    const worktree = 'src/els/agent-status-pty.test.ts:\nerror: broken\n(fail) fast check [5ms]\n1 fail';
    const report = buildGateBaselineReport(worktree, baseline);
    expect(report.introduced).toBe(1);
    expect(report.unknown).toBe(0);
  });

  test('loader errors and zero-failure runner timeouts remain fail-closed infrastructure-failure', () => {
    const loader = classifyBaselineProcess({
      status: 1,
      stdout: 'error: Cannot find package "missing-pkg" from "/tmp/base/a.test.ts"\n(fail) x\n1 fail',
    });
    expect(loader).toMatchObject({ status: 'unknown', unknownReason: 'infrastructure-failure' });

    const runnerTimeout = classifyBaselineProcess({
      status: 1,
      stderr: 'error: test runner timed out before collecting tests\n',
    });
    expect(runnerTimeout).toMatchObject({ status: 'unknown', unknownReason: 'infrastructure-failure' });
  });

  test('isBaselineIsolatedPtyTestFile selects real-screen PTY suites without matching unit or empty tests', () => {
    expect(isBaselineIsolatedPtyTestFile('src/els/agent-status-pty.test.ts')).toBe(true);
    expect(isBaselineIsolatedPtyTestFile('src/els/mail-wake-pty-e2e.test.ts')).toBe(true);
    expect(isBaselineIsolatedPtyTestFile('src/cli/els-app-tabs-pty.test.ts')).toBe(true);
    expect(isBaselineIsolatedPtyTestFile('src/tui/entry-steer-pty.test.ts')).toBe(true);

    expect(isBaselineIsolatedPtyTestFile('scripts/webclone/loop/finish-ruler-empty.test.ts')).toBe(false);
    expect(isBaselineIsolatedPtyTestFile('apps/pwa/src/components/inside/pty-decisions.test.ts')).toBe(false);
    expect(isBaselineIsolatedPtyTestFile('src/agent/pty-identity.test.ts')).toBe(false);
    expect(isBaselineIsolatedPtyTestFile('src/self-implement/gate-baseline.test.ts')).toBe(false);
  });

  test('mergeBaselineRuns preserves regular baseline verdict when an isolated PTY file hits budget-exceeded', () => {
    const regularOutput = makePreexistingFailures(3);
    const merged = mergeBaselineRuns([
      {
        files: ['src/els/darwin-suite.test.ts'],
        isolated: false,
        result: {
          status: 'test-fail',
          output: regularOutput,
          log: 'baseline tests failed with code 1',
          passedTestEvidence: {
            status: 'available',
            tests: [{ file: 'src/els/darwin-suite.test.ts', name: 'src/els/darwin-suite.test.ts > healthy' }],
            testCases: [{ file: 'src/els/darwin-suite.test.ts', name: 'src/els/darwin-suite.test.ts > healthy' }],
          },
        },
      },
      {
        files: ['src/els/agent-status-pty.test.ts'],
        isolated: true,
        result: {
          status: 'unknown',
          unknownReason: 'budget-exceeded',
          childResponsibility: 'none',
          log: 'baseline budget exceeded: 300000ms across 1 file(s)',
          output: '',
        },
      },
    ]);

    expect(merged.status).toBe('test-fail');
    expect(merged.timedOutFiles).toEqual(['src/els/agent-status-pty.test.ts']);
    expect(merged.passedTestEvidence?.status).toBe('available');
    expect(merged.log).toContain('isolated baseline PTY timeout/unknown: src/els/agent-status-pty.test.ts');

    const candidate = [
      regularOutput,
      'src/els/agent-status-pty.test.ts:',
      'error: screen blank',
      '(fail) renders 80x24 status [90ms]',
      '',
      '4 fail',
    ].join('\n');
    const report = buildGateBaselineReport(candidate, merged);
    expect(report.introduced).toBe(0);
    expect(report.preexisting).toBe(3);
    expect(report.unknown).toBe(1);
    expect(report.failures.find((f) => f.file === 'src/els/agent-status-pty.test.ts')?.unknownReason).toBe('baseline-timeout');
  });

  test('mergeBaselineRuns stays fail-closed when the regular batch is unknown or every isolated run is unknown', () => {
    const regularFailed = mergeBaselineRuns([
      {
        files: ['src/a.test.ts'],
        isolated: false,
        result: { status: 'unknown', unknownReason: 'infrastructure-failure', childResponsibility: 'none', log: 'loader failed' },
      },
      {
        files: ['src/els/agent-status-pty.test.ts'],
        isolated: true,
        result: { status: 'pass', output: '', log: 'baseline tests passed' },
      },
    ]);
    expect(regularFailed).toMatchObject({ status: 'unknown', unknownReason: 'infrastructure-failure' });

    const allIsolatedFailed = mergeBaselineRuns([
      {
        files: ['src/els/agent-status-pty.test.ts'],
        isolated: true,
        result: { status: 'unknown', unknownReason: 'budget-exceeded', childResponsibility: 'none', log: 'timeout' },
      },
    ]);
    expect(allIsolatedFailed).toMatchObject({
      status: 'unknown',
      unknownReason: 'budget-exceeded',
      timedOutFiles: ['src/els/agent-status-pty.test.ts'],
    });
  });
});

describe('GATE-BASELINE-INFRA-FAIL ② — detached HEAD receipt identity via head SHA', () => {
  test('remote child on detached HEAD with --base uses head SHA for receipt identity instead of branch-unavailable', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'elanous-detached-receipt-repo-'));
    const receipts = mkdtempSync(join(tmpdir(), 'elanous-detached-receipts-'));
    const previousChild = process.env.ELANOUS_GATE_REMOTE_CHILD;
    const previousIdentity = process.env.ELANOUS_GATE_REPOSITORY_IDENTITY;
    const write = (rel: string, content: string) => {
      const target = join(cwd, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    };
    const git = (args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
      return result.stdout.trim();
    };
    try {
      git(['init']);
      git(['config', 'user.email', 'gate-test@example.invalid']);
      git(['config', 'user.name', 'Gate Test']);
      git(['remote', 'add', 'origin', '/tmp/local-mirror.git']);
      write('bun.lock', '{"lockfileVersion":1}\n');
      write('src/a.ts', 'export const a = 1;\n');
      write('src/a.test.ts', "import { expect, test } from 'bun:test';\nimport { a } from './a.js';\ntest('a', () => expect(a).toBe(1));\n");
      git(['add', '.']);
      git(['commit', '-m', 'base']);
      const baseSha = git(['rev-parse', 'HEAD']);

      write('src/a.ts', 'export const a = 2;\n');
      git(['add', '.']);
      git(['commit', '-m', 'candidate 1']);
      const head1 = git(['rev-parse', 'HEAD']);
      git(['checkout', '--detach', head1]);
      expect(git(['branch', '--show-current'])).toBe('');

      process.env.ELANOUS_GATE_REMOTE_CHILD = '1';
      process.env.ELANOUS_GATE_REPOSITORY_IDENTITY = 'https://github.com/joosung80/elanous-agent';
      const executed: string[][] = [];
      const deps = {
        changedFiles: () => ({ files: ['src/a.ts'], baseRef: baseSha }),
        runTests: (_dir: string, files: readonly string[]) => {
          executed.push([...files]);
          return { status: 0, stdout: '1 pass\n0 fail\n', stderr: '' };
        },
        runBaseline: () => ({ status: 'pass' as const, output: '', log: '' }),
        gateReceiptDir: () => receipts,
        envKey: () => 'detached-test-env',
        runAndroidGate: () => 0,
        runIosGate: () => 0,
        runPwaGate: () => 0,
        runIsolationGate: () => 0,
        runMockModuleRestoreGate: () => 0,
        runModelHardcodeGate: () => 0,
        runDaemonPortGate: () => 0,
      };

      const first = runSelfGateCli(cwd, { base: baseSha, includeImporterTests: true }, deps);
      expect(first.exitCode).toBe(0);
      expect(first.lines.join('\n')).not.toContain('branch-unavailable');
      expect(first.lines.join('\n')).toContain('gate receipt: full radius (no-prior-receipt)');
      expect(executed).toEqual([['src/a.test.ts']]);

      const filesAfterFirst = readdirSync(receipts);
      expect(filesAfterFirst).toHaveLength(1);
      const savedReceipt = JSON.parse(readFileSync(join(receipts, filesAfterFirst[0]!), 'utf8')) as {
        branch: string;
        headSha: string;
        baseSha: string;
      };
      expect(savedReceipt.branch).toBe(`detached:${head1}`);
      expect(savedReceipt.headSha).toBe(head1);
      expect(savedReceipt.baseSha).toBe(baseSha);

      // Second run on the same detached HEAD inherits passing tests from its head-SHA receipt.
      const second = runSelfGateCli(cwd, { base: baseSha, includeImporterTests: true }, deps);
      expect(second.exitCode).toBe(0);
      expect(second.lines.join('\n')).toContain('gate receipt: inherited 1 · rerun 0');
      expect(executed).toEqual([['src/a.test.ts']]);

      // A different detached commit on the same base uses a distinct receipt key (no cross-PR collision).
      write('src/a.ts', 'export const a = 3;\n');
      git(['add', '.']);
      git(['commit', '-m', 'candidate 2']);
      const head2 = git(['rev-parse', 'HEAD']);
      const third = runSelfGateCli(cwd, { base: baseSha, includeImporterTests: true }, deps);
      expect(third.exitCode).toBe(0);
      expect(third.lines.join('\n')).toContain('gate receipt: full radius (no-prior-receipt)');
      expect(readdirSync(receipts)).toHaveLength(2);
      expect(head2).not.toBe(head1);
    } finally {
      if (previousChild === undefined) delete process.env.ELANOUS_GATE_REMOTE_CHILD;
      else process.env.ELANOUS_GATE_REMOTE_CHILD = previousChild;
      if (previousIdentity === undefined) delete process.env.ELANOUS_GATE_REPOSITORY_IDENTITY;
      else process.env.ELANOUS_GATE_REPOSITORY_IDENTITY = previousIdentity;
      rmSync(receipts, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
