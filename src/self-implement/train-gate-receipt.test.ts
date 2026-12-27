import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordPassedSelfGateReceipt, runTrainGateWithReceipts } from './train-gate-receipt.js';
import { gateEnvFingerprint, gateLockfileHash, loadGateReceipts } from './gate-receipt-registry.js';
import { GATE_REMOTE_DEFAULTS, type GateRemoteRunner } from './gate-remote.js';
import { runTrainGateOnHost } from './train-gate-remote.js';
import { classifyTrainPregateCarry, planGateTrainReceiptCarry } from '../../scripts/release-loop/gate-train-receipts.js';
import { livePaths, trainReceipt } from '../land-graph/train/live.js';
import { writePregateReceipt } from '../kit/receipt/index.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout.trim();
}

function repository(): { cwd: string; commit: string } {
  const cwd = mkdtempSync(join(tmpdir(), 'train-gate-receipt-'));
  roots.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Receipt test');
  git(cwd, 'config', 'user.email', 'receipt@test.local');
  writeFileSync(join(cwd, 'bun.lock'), 'receipt fixture lock');
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src/a.ts'), 'export const a = 1;\n');
  writeFileSync(join(cwd, 'src/b.ts'), 'export const b = 1;\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'receipt fixture');
  return { cwd, commit: git(cwd, 'rev-parse', 'HEAD') };
}

test('train receipt runs the full requested gate and records a passed measurement', () => {
  const { cwd, commit } = repository();
  const calls: string[] = [];
  const execute = (script: string) => {
    calls.push(script);
    return { status: 0, stdout: 'gate passed', stderr: '' };
  };
  const input = { repo: cwd, commit, baseSha: commit, changedFiles: ['src/a.test.ts', 'src/b.test.ts'] };

  expect(runTrainGateWithReceipts(input, execute)).toMatchObject({ status: 0, stdout: 'gate passed' });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("bun run test:deterministic 'src/a.test.ts' 'src/b.test.ts'");
  expect(calls[0]).toContain("--changed-files 'src/a.test.ts' 'src/b.test.ts'");
  expect(Object.values(loadGateReceipts(join(cwd, '.git', 'elanous-host-regate', 'gate-receipts.json'))))
    .toMatchObject([expect.objectContaining({ verdict: 'passed', radiusFiles: ['src/a.test.ts', 'src/b.test.ts'] })]);

  runTrainGateWithReceipts(input, execute);
  expect(calls).toHaveLength(2);
});

test('failed and unmeasured train runs never record passed receipts', () => {
  for (const status of [1, null] as const) {
    const { cwd, commit } = repository();
    let calls = 0;
    const result = runTrainGateWithReceipts({ repo: cwd, commit, baseSha: commit, changedFiles: ['src/a.test.ts'] }, () => {
      calls++;
      return { status, stdout: '', stderr: 'not passed' };
    });
    expect(result.status).toBe(status);
    expect(calls).toBe(1);
    expect(Object.values(loadGateReceipts(join(cwd, '.git', 'elanous-host-regate', 'gate-receipts.json'))))
      .toHaveLength(0);
  }
});

test('a corrupt registry does not suppress or change the full gate result', () => {
  const { cwd, commit } = repository();
  const registryPath = join(cwd, '.git', 'elanous-host-regate', 'gate-receipts.json');
  mkdirSync(join(cwd, '.git', 'elanous-host-regate'), { recursive: true });
  writeFileSync(registryPath, '{broken json');
  let calls = 0;
  const result = runTrainGateWithReceipts({ repo: cwd, commit, baseSha: commit, changedFiles: ['src/a.test.ts'] }, () => {
    calls++;
    return { status: 0, stdout: 'gate passed', stderr: '' };
  });
  expect(result).toMatchObject({ status: 0, stdout: 'gate passed' });
  expect(calls).toBe(1);
  expect(Object.values(loadGateReceipts(registryPath))).toMatchObject([
    expect.objectContaining({ verdict: 'passed', radiusFiles: ['src/a.test.ts'] }),
  ]);
});

test('remote scratch registry payload receives the newly written receipt', () => {
  const { cwd, commit } = repository();
  const payloadRoot = mkdtempSync(join(tmpdir(), 'train-gate-payload-registry-'));
  roots.push(payloadRoot);
  const payloadPath = join(payloadRoot, 'gate-receipts.json');
  writeFileSync(payloadPath, '{}\n');
  const previous = process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH;
  process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH = payloadPath;
  try {
    const result = runTrainGateWithReceipts({ repo: cwd, commit, baseSha: commit, changedFiles: ['src/a.ts'] },
      () => ({ status: 0, stdout: 'gate passed', stderr: '' }));
    expect(result.status).toBe(0);
    expect(Object.values(loadGateReceipts(payloadPath))).toMatchObject([
      expect.objectContaining({ verdict: 'passed', radiusFiles: ['src/a.ts'] }),
    ]);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH;
    else process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH = previous;
  }
});

test('passed self gate records only measured changed-only interference and the receipt can carry a test', async () => {
  const { cwd } = repository();
  writeFileSync(join(cwd, 'src/other.test.ts'), 'import { test } from "bun:test"; test("other", () => {});\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'base test radius');
  const base = git(cwd, 'rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'src/a.test.ts'), 'import { test } from "bun:test"; test("a", () => {});\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'changed test');
  const head = git(cwd, 'rev-parse', 'HEAD');
  const receiptPath = join(cwd, '.git', 'receipts.json');
  const summaryPath = join(cwd, 'summary.json');
  writeFileSync(summaryPath, JSON.stringify({ head40: head, base40: base, exitCode: 0, verdict: 'passed',
    introduced: 0, unknown: 0, unrunImporters: 0, cohort: ['src/a.test.ts'],
    typecheck: { status: 'passed', base40: base, head40: head, exitCode: 0, newErrors: 0 } }));
  const prior = process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH;
  process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH = receiptPath;
  try {
    let observed: readonly string[] = [];
    const receipt = await recordPassedSelfGateReceipt({ repo: cwd, commit: head, baseSha: base,
      changedFiles: ['src/a.test.ts'], summaryPath }, async (files) => {
      observed = files;
      return { status: 'no-interference' };
    });
    expect(observed).toEqual(['src/a.test.ts']);
    expect(receipt).toMatchObject({ headCommit: head, baseCommit: base, radiusFiles: ['src/a.test.ts'],
      checks: ['test-interference:changed-only'], verdict: 'passed' });
    const plan = planGateTrainReceiptCarry({ repo: cwd, commit: head, receiptPath,
      bunVersion: process.versions.bun!, lockfileHash: gateLockfileHash(cwd),
      envFingerprint: gateEnvFingerprint(process.env) });
    expect(plan?.carriedFiles).toEqual(['src/a.test.ts']);
    expect(await recordPassedSelfGateReceipt({ repo: cwd, commit: head, baseSha: base,
      changedFiles: ['src/a.test.ts'], summaryPath }, async () => ({ status: 'unmeasurable' }))).toBeUndefined();
  } finally {
    if (prior === undefined) delete process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH;
    else process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH = prior;
  }
});

test('remote train gate wrapper runs the receipt CLI marker writer and harvests its cut registry for carry', async () => {
  const { cwd } = repository();
  writeFileSync(join(cwd, 'src/other.test.ts'), 'import { test } from "bun:test"; test("other", () => {});\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'base with another test to keep sweeping');
  const base = git(cwd, 'rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'src/a.test.ts'), 'import { test } from "bun:test"; test("a", () => {});\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'measured test');
  const head = git(cwd, 'rev-parse', 'HEAD');
  const artifactDir = join(cwd, 'remote-artifacts');
  mkdirSync(artifactDir);
  const fakeBin = join(artifactDir, 'bin');
  mkdirSync(fakeBin);
  const fakeBun = join(fakeBin, 'bun');
  const realBun = `'${process.execPath.replaceAll("'", `'\\''`)}'`;
  writeFileSync(fakeBun, `#!/bin/sh\nif [ "$1" = "--version" ]; then exec ${realBun} --version; fi\nexit 0\n`, { mode: 0o755 });
  const summaryPath = join(artifactDir, 'summary.json');
  writeFileSync(summaryPath, JSON.stringify({ head40: head, base40: base, exitCode: 0, verdict: 'passed',
    introduced: 0, unknown: 0, unrunImporters: 0, cohort: ['src/a.test.ts'],
    typecheck: { status: 'passed', base40: base, head40: head, exitCode: 0, newErrors: 0 } }));
  const previous = process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH;
  delete process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH;
  try {
    const receipt = await recordPassedSelfGateReceipt({ repo: cwd, commit: head, baseSha: base,
      changedFiles: ['src/a.test.ts'], summaryPath }, async () => ({ status: 'no-interference' }));
    expect(receipt?.headCommit).toBe(head);
    const artifactRegistry = join(artifactDir, 'gate-receipts.json');
    const artifactRows = loadGateReceipts(artifactRegistry);
    expect(Object.values(artifactRows))
      .toMatchObject([expect.objectContaining({ headCommit: head, verdict: 'passed' })]);

    // Exercise the real remote CLI marker writer and the actual wrapper harvest path; only SSH
    // transport is simulated. Stubbed bun gate subprocesses keep this fixture fast and bounded.
    const cutRegistry = join(cwd, '.git', 'elanous-host-regate', 'gate-receipts.json');
    const runner: GateRemoteRunner = {
      local(cmd, args, commandCwd) {
        if (cmd === 'git' && args[0] === 'rev-parse' && args.at(-1)?.startsWith('origin/main'))
          return { rc: 0, stdout: `${base}\n`, stderr: '' };
        if (cmd === 'git' && args[0] === 'config')
          return { rc: 0, stdout: 'git@github.com:joosung80/elanous-agent.git\n', stderr: '' };
        if (cmd === 'git' && args[0] === 'push') return { rc: 0, stdout: '', stderr: '' };
        const result = spawnSync(cmd, args, { cwd: commandCwd, encoding: 'utf8' });
        return { rc: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '',
          ...(result.error ? { error: result.error.message } : {}) };
      },
      ssh(_host, script) {
        expect(script).toContain("'bun' 'src/self-implement/train-gate-receipt.ts'");
        const remoteEnv = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
          ELANOUS_GATE_RECEIPT_REGISTRY_PATH: artifactRegistry };
        const cliInput = JSON.stringify({ repo: cwd, commit: head, baseSha: base,
          changedFiles: ['src/a.test.ts'], deletedFiles: [], scenarioTests: [] });
        const result = spawnSync(process.execPath, [join(import.meta.dir, 'train-gate-receipt.ts'), cliInput], {
          cwd, encoding: 'utf8', env: remoteEnv,
        });
        return { rc: 0, stdout: result.stdout ?? '', stderr: `${result.stderr ?? ''}\n__GATE_REMOTE_RC=${result.status ?? 1}\n` };
      },
    };
    const gate = await runTrainGateOnHost({ repo: cwd, commit: head, baseSha: base, changedFiles: ['src/a.test.ts'],
      settings: { ...GATE_REMOTE_DEFAULTS, candidates: () => ['msb1'], host: 'msb1', slotWaitSeconds: 0 } }, runner, { observe: () => {} });
    expect(gate).toMatchObject({ outcome: 'pass', rc: 0, host: 'msb1' });
    expect(Object.values(loadGateReceipts(cutRegistry))).toEqual(expect.arrayContaining([
      expect.objectContaining({ headCommit: head, verdict: 'passed' }),
    ]));
    const carry = planGateTrainReceiptCarry({ repo: cwd, commit: head, receiptPath: cutRegistry,
      bunVersion: process.versions.bun!, lockfileHash: gateLockfileHash(cwd), envFingerprint: gateEnvFingerprint(process.env) });
  expect(carry?.carriedFiles, JSON.stringify(carry)).toEqual(['src/a.test.ts']);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH;
    else process.env.ELANOUS_GATE_RECEIPT_REGISTRY_PATH = previous;
  }
});

test('deleted test paths remain in PWA radius but are never passed to the test runner', () => {
  const { cwd, commit } = repository();
  let script = '';
  runTrainGateWithReceipts({
    repo: cwd,
    commit,
    baseSha: commit,
    changedFiles: ['src/gone.test.ts', 'src/new.test.ts'],
    deletedFiles: ['src/gone.test.ts'],
  }, (value) => { script = value; return { status: 0, stdout: '', stderr: '' }; });
  const testStep = script.split(' && ').find((step) => step.startsWith('bun run test:deterministic')) ?? '';
  expect(testStep).toContain("'src/new.test.ts'");
  expect(testStep).not.toContain('gone.test.ts');
  expect(script).toContain("--changed-files 'src/gone.test.ts' 'src/new.test.ts'");
});

test('train intake keeps a GREEN receipt across a main-only merge without a recorded base', () => {
  const { cwd, commit } = repository();
  git(cwd, 'checkout', '-qb', 'feature');
  writeFileSync(join(cwd, 'src/a.ts'), 'export const a = 2;\n');
  git(cwd, 'commit', '-qam', 'PR change');
  const oldHead = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(join(cwd, 'src/b.ts'), 'export const b = 2;\n');
  git(cwd, 'commit', '-qam', 'main change');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(cwd, 'checkout', '-q', 'feature');
  git(cwd, 'merge', '-q', '--no-edit', 'main');
  const head = git(cwd, 'rev-parse', 'HEAD');
  expect(git(cwd, 'merge-base', 'origin/main', oldHead)).toBe(commit);
  const greenDir = join(cwd, 'RES', 'evidence', 'PREGATE-GREEN');
  const paths = { ...livePaths({ LAND_TRAIN_REPO: cwd }), seatState: cwd, stateRoot: cwd, greenDir };
  const dir = join(greenDir, `7-${oldHead.slice(0, 12)}-fixture`);
  writePregateReceipt(dir, { pr: 7, head: oldHead, status: 'LIGHT_PASS_NOT_FULL_GATE' });
  expect(trainReceipt({ stateRoot: cwd, receipt: () => null }, 7, head, paths)).toBeNull();
  writePregateReceipt(dir, { pr: 7, head: oldHead, status: 'LIGHT_PASS_NOT_FULL_GATE',
    steps: [{ name: 'ratchet', exit: 0 }] });
  expect(trainReceipt({ stateRoot: cwd, receipt: () => null }, 7, head, paths)?.dir).toBe(dir);
});

test('carry measures focused imports on both heads and retains whitespace changes', () => {
  const { cwd } = repository();
  writeFileSync(join(cwd, 'src/a.test.ts'), "import { a } from './a';\nvoid a;\n");
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'focused test');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(cwd, 'checkout', '-qb', 'feature');
  writeFileSync(join(cwd, 'src/b.ts'), 'export const b = 2;\n');
  git(cwd, 'commit', '-qam', 'unrelated');
  const receiptHead = git(cwd, 'rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'src/b.ts'), 'export const b = 3;\n');
  git(cwd, 'commit', '-qam', 'still unrelated');
  const classify = () => classifyTrainPregateCarry({ repo: cwd, main: 'origin/main', receiptHead,
    head: git(cwd, 'rev-parse', 'HEAD'), focused: ['src/a.test.ts'] });
  expect(classify()).toMatchObject({ kind: 'outside', why: expect.stringContaining('src/b.ts') });
  writeFileSync(join(cwd, 'src/a.ts'), 'export const a  = 1;\n');
  git(cwd, 'commit', '-qam', 'focused dependency changed');
  expect(classify()).toMatchObject({ kind: 'regate', why: expect.stringContaining('src/a.test.ts') });
});
