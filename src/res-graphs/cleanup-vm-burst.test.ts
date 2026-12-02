import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readVmLifecycleEvents } from '../resource-ledger/vm-lifecycle-ledger.js';
import {
  cleanupVmBurstPaths,
  defaultCleanupVmBurstIo,
  loadCleanupVmBurstPolicy,
  parseCleanupVmBurstPolicy,
  runCleanupVmBurst,
  verifyCleanupVmBurstReceipts,
  type CleanupVmBurstAuditEntry,
  type CleanupVmBurstDevice,
  type CleanupVmBurstIo,
} from './cleanup-vm-burst.js';

const DESIRED_SHA = 'a1b2c3d4e5f60123456789abcdef0123456789ab';

function fakeDevice(): CleanupVmBurstDevice {
  return {
    async bakeImage({ buildSha, version }) {
      return { ok: true, imageId: `img-golden-v${version}-${buildSha.slice(0, 8)}`, bakeCostUsd: 0.4, verified: true };
    },
    async launchVm({ vmId, imageId, expectedSha }) {
      return { ok: true, vmId, imageId, actualSha: expectedSha };
    },
    async deleteImage() {
      return { ok: true };
    },
    async sanitizeVm() {
      return { ok: true, sanitized: true, redCount: 0 };
    },
    async runWork({ kind, workRef }) {
      return { ok: true, passed: true, detail: `${kind} ${workRef} PASS` };
    },
    async stopVm({ vmId }) {
      return { ok: true, restartCommand: `eln hosts start ${vmId}`, diskPreserved: true };
    },
  };
}

function readAudit(path: string): CleanupVmBurstAuditEntry[] {
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as CleanupVmBurstAuditEntry);
}

describe('cleanup-vm-burst policy pack', () => {
  test('loads graphs/policies/cleanup-vm-burst.yaml and rejects invalid policies', () => {
    const policy = loadCleanupVmBurstPolicy();
    expect(policy).toEqual({
      schema: 1,
      window: { maxDurationMin: 180 },
      providers: { required: ['gcp', 'aws'] },
      work: { minPasses: 1 },
    });
    expect(() => parseCleanupVmBurstPolicy('schema: 2\nwindow:\n  max_duration_min: 180\nproviders:\n  required: [gcp]\nwork:\n  min_passes: 1\n')).toThrow();
    expect(() => parseCleanupVmBurstPolicy('schema: 1\nwindow:\n  max_duration_min: 0\nproviders:\n  required: [gcp, aws]\nwork:\n  min_passes: 1\n')).toThrow();
  });
});

describe('host cleanup standby VM burst — golden image, sanitize, READY, work PASS, stop, alloc & failure injections', () => {
  test('happy path (cleanup-ended within 3h): gcp+aws golden-image sanitized READY, pregate PASS, stops & alloc cost receipt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cleanup-burst-ok-'));
    try {
      const startedAt = new Date('2026-12-01T10:00:00.000Z');
      const cleanupEndedAt = new Date('2026-12-01T12:00:00.000Z');
      const res = await runCleanupVmBurst(
        {
          evidenceDir: dir,
          desiredSha: DESIRED_SHA,
          actor: 'SEAT-GUARDIAN',
          startedAt,
          cleanupEndedAt,
          vms: [
            { provider: 'gcp', vmId: 'gcp-standby-1', ratePerHourUsd: 1.35 },
            { provider: 'aws', vmId: 'aws-standby-1', ratePerHourUsd: 1.14 },
          ],
          work: { provider: 'aws', kind: 'pregate', workRef: 'pr:41856' },
        },
        fakeDevice(),
      );

      expect(res.status).toBe('pass');
      expect(res.label).toBe('PASS');
      expect(res.readyReceipts?.gcp?.sanitized).toBe(true);
      expect(res.readyReceipts?.gcp?.ready).toBe(true);
      expect(res.readyReceipts?.aws?.sanitized).toBe(true);
      expect(res.readyReceipts?.aws?.ready).toBe(true);
      expect(res.workReceipt?.passed).toBe(true);
      expect(res.stopReceipts?.gcp?.reason).toBe('cleanup-ended');
      expect(res.stopReceipts?.gcp?.durationMin).toBe(120);
      expect(res.stopReceipts?.aws?.reason).toBe('cleanup-ended');
      expect(res.allocReceipt?.withinCap).toBe(true);
      expect(res.allocReceipt?.estUsd).toBeGreaterThan(0);
      expect(res.bundleText).toContain('READY[gcp]');
      expect(res.bundleText).toContain('READY[aws]');
      expect(res.bundleText).toContain('WORK passes=1 passed=true');
      expect(res.bundleText).toContain('STOP[gcp]');
      expect(res.bundleText).toContain('STOP[aws]');
      expect(res.bundleText).toContain('ALLOC ');

      const lifecycle = readVmLifecycleEvents(res.paths.lifecycleLedger);
      expect(lifecycle.map(e => `${e.provider}:${e.action}`)).toEqual(['gcp:start', 'aws:start', 'gcp:stop', 'aws:stop']);
      const audit = readAudit(res.paths.verdictLedger);
      expect(audit.at(-1)?.status).toBe('pass');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('3-hour window cap enforces stop at 180 min when cleanup exceeds window', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cleanup-burst-3h-'));
    try {
      const startedAt = new Date('2026-12-01T10:00:00.000Z');
      const res = await runCleanupVmBurst(
        {
          evidenceDir: dir,
          desiredSha: DESIRED_SHA,
          actor: 'SEAT-GUARDIAN',
          startedAt,
          cleanupEndedAt: new Date('2026-12-01T14:30:00.000Z'),
          vms: [
            { provider: 'gcp', vmId: 'gcp-standby-1', ratePerHourUsd: 1.35 },
            { provider: 'aws', vmId: 'aws-standby-1', ratePerHourUsd: 1.14 },
          ],
          work: { provider: 'gcp', kind: 'pregate', workRef: 'pr:41856' },
        },
        fakeDevice(),
      );
      expect(res.status).toBe('pass');
      expect(res.stopReceipts?.gcp?.reason).toBe('window-expired');
      expect(res.stopReceipts?.gcp?.durationMin).toBe(180);
      expect(res.stopReceipts?.aws?.durationMin).toBe(180);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('failure injection 1: READY or alloc cost receipt read failure records 확인 불가 (unverifiable)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cleanup-burst-readfail-'));
    try {
      const baseIo = defaultCleanupVmBurstIo();
      const startedAt = new Date('2026-12-01T10:00:00.000Z');
      const ok = await runCleanupVmBurst(
        {
          evidenceDir: dir,
          desiredSha: DESIRED_SHA,
          actor: 'SEAT-GUARDIAN',
          startedAt,
          cleanupEndedAt: new Date('2026-12-01T11:30:00.000Z'),
          vms: [
            { provider: 'gcp', vmId: 'gcp-standby-1', ratePerHourUsd: 1.35 },
            { provider: 'aws', vmId: 'aws-standby-1', ratePerHourUsd: 1.14 },
          ],
          work: { provider: 'aws', kind: 'check', workRef: 'pr:41856' },
        },
        fakeDevice(),
        baseIo,
      );
      expect(ok.status).toBe('pass');
      const paths = cleanupVmBurstPaths(dir);

      const failReadyReadIo: CleanupVmBurstIo = {
        ...baseIo,
        readReceipt(p) {
          if (p === paths.ready.gcp) throw new Error('EIO: simulated READY receipt read failure');
          return baseIo.readReceipt(p);
        },
      };
      const vReady = verifyCleanupVmBurstReceipts(paths, loadCleanupVmBurstPolicy(), failReadyReadIo, startedAt);
      expect(vReady.status).toBe('unverifiable');
      expect(vReady.label).toBe('확인 불가');
      expect(vReady.failureKind).toBe('read-ready-receipt');

      const failAllocReadIo: CleanupVmBurstIo = {
        ...baseIo,
        readReceipt(p) {
          if (p === paths.alloc) throw new Error('EIO: simulated alloc cost receipt read failure');
          return baseIo.readReceipt(p);
        },
      };
      const vAlloc = verifyCleanupVmBurstReceipts(paths, loadCleanupVmBurstPolicy(), failAllocReadIo, startedAt);
      expect(vAlloc.status).toBe('unverifiable');
      expect(vAlloc.label).toBe('확인 불가');
      expect(vAlloc.failureKind).toBe('read-alloc-receipt');

      const audit = readAudit(paths.verdictLedger);
      expect(audit.filter(e => e.status === 'unverifiable' && e.label === '확인 불가')).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('failure injection 2: work or stop receipt write failure records 실패 (failed)', async () => {
    const dirWork = mkdtempSync(join(tmpdir(), 'cleanup-burst-workwrite-'));
    const dirStop = mkdtempSync(join(tmpdir(), 'cleanup-burst-stopwrite-'));
    try {
      const baseIo = defaultCleanupVmBurstIo();
      const startedAt = new Date('2026-12-01T10:00:00.000Z');
      const pathsWork = cleanupVmBurstPaths(dirWork);
      const failWorkWriteIo: CleanupVmBurstIo = {
        ...baseIo,
        writeReceipt(p, content) {
          if (p === pathsWork.work) throw new Error('ENOSPC: simulated work receipt write failure');
          baseIo.writeReceipt(p, content);
        },
      };
      const rWork = await runCleanupVmBurst(
        {
          evidenceDir: dirWork,
          desiredSha: DESIRED_SHA,
          actor: 'SEAT-GUARDIAN',
          startedAt,
          cleanupEndedAt: new Date('2026-12-01T11:00:00.000Z'),
          vms: [
            { provider: 'gcp', vmId: 'gcp-standby-1', ratePerHourUsd: 1.35 },
            { provider: 'aws', vmId: 'aws-standby-1', ratePerHourUsd: 1.14 },
          ],
          work: { provider: 'aws', kind: 'pregate', workRef: 'pr:41856' },
        },
        fakeDevice(),
        failWorkWriteIo,
      );
      expect(rWork.status).toBe('failed');
      expect(rWork.label).toBe('실패');
      expect(rWork.failureKind).toBe('write-work-receipt');
      expect(readAudit(pathsWork.verdictLedger).at(-1)).toMatchObject({ status: 'failed', label: '실패', failureKind: 'write-work-receipt' });

      const pathsStop = cleanupVmBurstPaths(dirStop);
      const failStopWriteIo: CleanupVmBurstIo = {
        ...baseIo,
        writeReceipt(p, content) {
          if (p === pathsStop.stop.aws) throw new Error('EACCES: simulated stop receipt write failure');
          baseIo.writeReceipt(p, content);
        },
      };
      const rStop = await runCleanupVmBurst(
        {
          evidenceDir: dirStop,
          desiredSha: DESIRED_SHA,
          actor: 'SEAT-GUARDIAN',
          startedAt,
          cleanupEndedAt: new Date('2026-12-01T11:00:00.000Z'),
          vms: [
            { provider: 'gcp', vmId: 'gcp-standby-1', ratePerHourUsd: 1.35 },
            { provider: 'aws', vmId: 'aws-standby-1', ratePerHourUsd: 1.14 },
          ],
          work: { provider: 'gcp', kind: 'hand', workRef: 'cell:cleanup-burst-check' },
        },
        fakeDevice(),
        failStopWriteIo,
      );
      expect(rStop.status).toBe('failed');
      expect(rStop.label).toBe('실패');
      expect(rStop.failureKind).toBe('write-stop-receipt');
      expect(readAudit(pathsStop.verdictLedger).at(-1)).toMatchObject({ status: 'failed', label: '실패', failureKind: 'write-stop-receipt' });
    } finally {
      rmSync(dirWork, { recursive: true, force: true });
      rmSync(dirStop, { recursive: true, force: true });
    }
  });
});
