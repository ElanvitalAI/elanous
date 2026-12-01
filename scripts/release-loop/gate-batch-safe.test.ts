import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertGateHostPodPoolZero,
  checkGateHostPodPoolZero,
  loadGateBatchSafe,
  loadGatePoolZeroPrecheckPolicy,
  readGatePoolZeroLedger,
  type KubectlRunner,
} from './gate-batch-safe';

const BASE_NOW_MS = 1_800_000_000_000;

test('gate batch is disabled unless a file has explicit evidence in the opt-in list', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-batch-safe-'));
  try {
    expect(loadGateBatchSafe(root).size).toBe(0);
    mkdirSync(join(root, 'release'));
    writeFileSync(join(root, 'release/gate-batch-safe.json'), JSON.stringify({ env: 'linux-pod', tests: [
      { file: 'src/a.test.ts', evidence: 'same rc and JUnit identities in own and batch Pods' },
    ] }));
    expect([...loadGateBatchSafe(root)]).toEqual(['src/a.test.ts']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('gate batch refuses malformed or unevidenced entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-batch-bad-'));
  try {
    mkdirSync(join(root, 'release'));
    for (const tests of [[{ file: 'src/a.test.ts', evidence: '' }], [
      { file: 'src/a.test.ts', evidence: 'a' }, { file: 'src/a.test.ts', evidence: 'b' },
    ]]) {
      writeFileSync(join(root, 'release/gate-batch-safe.json'), JSON.stringify({ env: 'linux-pod', tests }));
      expect(() => loadGateBatchSafe(root)).toThrow('invalid gate batch safe list');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('INFRA-GATE-POOL-ZERO-PRECHECK: loads declarative YAML policy', () => {
  const policy = loadGatePoolZeroPrecheckPolicy();
  expect(policy.schema).toBe(1);
  expect(policy.maxAllowedResidualPods).toBe(0);
  expect(policy.failClosedOnProbeError).toBe(true);
  expect(policy.blockingPhases).toEqual(['Running', 'Pending', 'Unknown']);
});

test('INFRA-GATE-POOL-ZERO-PRECHECK: 1 residual pod denies gate entry even when declared podTarget is 0 and records ledger reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-pool-zero-deny-'));
  try {
    const ledgerPath = join(root, 'gate-pool-zero.jsonl');
    const seenArgs: string[][] = [];
    const mockKubectl: KubectlRunner = (args) => {
      seenArgs.push([...args]);
      return {
        status: 0,
        stderr: '',
        stdout: JSON.stringify({
          items: [
            {
              metadata: { name: 'harness-worker-1', namespace: 'elanous-pods' },
              spec: { nodeName: 'gate-node-alpha' },
              status: { phase: 'Running' },
            },
            {
              metadata: { name: 'completed-job-0', namespace: 'elanous-pods' },
              spec: { nodeName: 'gate-node-alpha' },
              status: { phase: 'Succeeded' },
            },
          ],
        }),
      };
    };

    const entry = checkGateHostPodPoolZero({
      gateHost: 'gate-node-alpha',
      declaredPodTarget: 0,
      nowMs: BASE_NOW_MS,
      ledgerPath,
      kubectl: mockKubectl,
    });

    expect(entry.allowed).toBe(false);
    expect(entry.reasonCode).toBe('residual_pods_detected');
    expect(entry.declaredPodTarget).toBe(0);
    expect(entry.residualPodCount).toBe(1);
    expect(entry.residualPods).toEqual([
      {
        name: 'harness-worker-1',
        namespace: 'elanous-pods',
        phase: 'Running',
        nodeName: 'gate-node-alpha',
      },
    ]);
    expect(entry.reason).toContain('harness-worker-1');
    expect(seenArgs[0]).toContain('spec.nodeName=gate-node-alpha');

    const ledger = readGatePoolZeroLedger(ledgerPath);
    expect(ledger.length).toBe(1);
    expect(ledger[0]?.reasonCode).toBe('residual_pods_detected');
    expect(ledger[0]?.canonicalDigest).toBe(entry.canonicalDigest);

    expect(() =>
      assertGateHostPodPoolZero({
        gateHost: 'gate-node-alpha',
        declaredPodTarget: 0,
        nowMs: BASE_NOW_MS + 1_000,
        ledgerPath,
        kubectl: mockKubectl,
      }),
    ).toThrow('INFRA-GATE-POOL-ZERO-PRECHECK:residual_pods_detected');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('INFRA-GATE-POOL-ZERO-PRECHECK: allows gate entry when live kubectl verifies 0 active pods on gate host', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-pool-zero-allow-'));
  try {
    const ledgerPath = join(root, 'gate-pool-zero.jsonl');
    const mockKubectl: KubectlRunner = () => ({
      status: 0,
      stderr: '',
      stdout: JSON.stringify({
        items: [
          {
            metadata: { name: 'other-node-pod', namespace: 'elanous-pods' },
            spec: { nodeName: 'worker-node-beta' },
            status: { phase: 'Running' },
          },
          {
            metadata: { name: 'finished-pod', namespace: 'elanous-pods' },
            spec: { nodeName: 'gate-node-alpha' },
            status: { phase: 'Succeeded' },
          },
        ],
      }),
    });

    const entry = assertGateHostPodPoolZero({
      gateHost: 'gate-node-alpha',
      declaredPodTarget: 0,
      nowMs: BASE_NOW_MS,
      ledgerPath,
      kubectl: mockKubectl,
    });

    expect(entry.allowed).toBe(true);
    expect(entry.reasonCode).toBe('gate_pool_zero_verified');
    expect(entry.residualPodCount).toBe(0);
    expect(readGatePoolZeroLedger(ledgerPath).length).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('INFRA-GATE-POOL-ZERO-PRECHECK: fails closed on kubectl probe error or malformed JSON', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-pool-zero-fail-'));
  try {
    const ledgerPath = join(root, 'gate-pool-zero.jsonl');
    const errEntry = checkGateHostPodPoolZero({
      gateHost: 'gate-node-alpha',
      declaredPodTarget: 0,
      nowMs: BASE_NOW_MS,
      ledgerPath,
      kubectl: () => ({ status: 1, stdout: '', stderr: 'connection refused' }),
    });
    expect(errEntry.allowed).toBe(false);
    expect(errEntry.reasonCode).toBe('kubectl_probe_failed');
    expect(errEntry.residualPodCount).toBeNull();

    const jsonEntry = checkGateHostPodPoolZero({
      gateHost: 'gate-node-alpha',
      declaredPodTarget: 0,
      nowMs: BASE_NOW_MS + 1_000,
      ledgerPath,
      kubectl: () => ({ status: 0, stdout: '{bad-json', stderr: '' }),
    });
    expect(jsonEntry.allowed).toBe(false);
    expect(jsonEntry.reasonCode).toBe('kubectl_invalid_json');
    expect(jsonEntry.residualPodCount).toBeNull();

    const ledger = readGatePoolZeroLedger(ledgerPath);
    expect(ledger.map((e) => e.reasonCode)).toEqual([
      'kubectl_probe_failed',
      'kubectl_invalid_json',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
