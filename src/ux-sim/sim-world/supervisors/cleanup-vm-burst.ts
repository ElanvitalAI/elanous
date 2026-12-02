// SIM-WORLD supervisors · CLEANUP-VM-BURST-STANDBY:
// Zero-cost test-universe proof for host cleanup standby VM burst (1 gcp + 1 aws):
// golden image + sanitize -> READY receipts -> 1 real-work PASS -> stop at cleanup-end or <=3h ->
// alloc cost receipt within monthly cap, PLUS failure injections (READY/alloc read fail -> 확인 불가,
// work/stop write fail -> 실패).
import { join } from 'node:path';
import {
  cleanupVmBurstPaths,
  defaultCleanupVmBurstIo,
  loadCleanupVmBurstPolicy,
  runCleanupVmBurst,
  verifyCleanupVmBurstReceipts,
  type CleanupVmBurstDevice,
  type CleanupVmBurstIo,
} from '../../../res-graphs/cleanup-vm-burst.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function simDevice(seed: number): CleanupVmBurstDevice {
  return {
    async bakeImage({ buildSha, version }) {
      return { ok: true, imageId: `img-s${seed}-v${version}-${buildSha.slice(0, 8)}`, bakeCostUsd: 0.4, verified: true };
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
      return { ok: true, passed: true, detail: `seed=${seed} ${kind} ${workRef} PASS` };
    },
    async stopVm({ vmId }) {
      return { ok: true, restartCommand: `eln hosts start ${vmId}`, diskPreserved: true };
    },
  };
}

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, diff?: unknown): SimWorldScenarioOutcome => ({
    ok: false,
    reason,
    diff: diff === undefined ? reason : typeof diff === 'string' ? diff : JSON.stringify(diff),
  });

  const policy = loadCleanupVmBurstPolicy();
  const baseIo = defaultCleanupVmBurstIo();
  const desiredSha = `${String(ctx.seed).padStart(2, '0')}a1b2c3d4e5f60123456789abcdef0123456789`;
  const startedAt = new Date(Date.parse('2026-12-01T10:00:00.000Z') + ctx.seed * 60_000);
  const cleanupEndedAt = new Date(startedAt.getTime() + (ctx.seed % 2 === 0 ? 150 : 210) * 60_000);
  const vms = [
    { provider: 'gcp' as const, vmId: `gcp-sim-${ctx.seed}`, ratePerHourUsd: 1.35 },
    { provider: 'aws' as const, vmId: `aws-sim-${ctx.seed}`, ratePerHourUsd: 1.14 },
  ];

  const okDir = join(ctx.universeRoot, `burst-ok-s${ctx.seed}-${ctx.engine}`);
  const ok = await runCleanupVmBurst(
    {
      evidenceDir: okDir,
      desiredSha,
      actor: 'SEAT-GUARDIAN',
      startedAt,
      cleanupEndedAt,
      vms,
      work: { provider: ctx.seed % 2 === 0 ? 'aws' : 'gcp', kind: 'pregate', workRef: `pr:sim-${ctx.seed}` },
      policy,
    },
    simDevice(ctx.seed),
    baseIo,
  );
  if (ok.status !== 'pass' || !ok.readyReceipts?.gcp?.ready || !ok.readyReceipts?.aws?.ready || !ok.workReceipt?.passed || !ok.allocReceipt?.withinCap) {
    return fail('happy-path-failed', { status: ok.status, failureKind: ok.failureKind, detail: ok.detail });
  }
  const wantReason = ctx.seed % 2 === 0 ? 'cleanup-ended' : 'window-expired';
  if (ok.stopReceipts?.gcp?.reason !== wantReason || ok.stopReceipts?.aws?.reason !== wantReason) {
    return fail('stop-reason-mismatch', { wantReason, gcp: ok.stopReceipts?.gcp?.reason, aws: ok.stopReceipts?.aws?.reason });
  }

  const okPaths = cleanupVmBurstPaths(okDir);
  const readyReadFailIo: CleanupVmBurstIo = {
    ...baseIo,
    readReceipt(p) {
      if (p === okPaths.ready.gcp) throw new Error('injected READY read failure');
      return baseIo.readReceipt(p);
    },
  };
  const vReady = verifyCleanupVmBurstReceipts(okPaths, policy, readyReadFailIo, cleanupEndedAt);
  if (vReady.status !== 'unverifiable' || vReady.label !== '확인 불가' || vReady.failureKind !== 'read-ready-receipt') {
    return fail('ready-read-injection', vReady);
  }

  const allocReadFailIo: CleanupVmBurstIo = {
    ...baseIo,
    readReceipt(p) {
      if (p === okPaths.alloc) throw new Error('injected alloc read failure');
      return baseIo.readReceipt(p);
    },
  };
  const vAlloc = verifyCleanupVmBurstReceipts(okPaths, policy, allocReadFailIo, cleanupEndedAt);
  if (vAlloc.status !== 'unverifiable' || vAlloc.label !== '확인 불가' || vAlloc.failureKind !== 'read-alloc-receipt') {
    return fail('alloc-read-injection', vAlloc);
  }

  const workFailDir = join(ctx.universeRoot, `burst-workfail-s${ctx.seed}-${ctx.engine}`);
  const workFailPaths = cleanupVmBurstPaths(workFailDir);
  const workWriteFailIo: CleanupVmBurstIo = {
    ...baseIo,
    writeReceipt(p, content) {
      if (p === workFailPaths.work) throw new Error('injected work write failure');
      baseIo.writeReceipt(p, content);
    },
  };
  const vWork = await runCleanupVmBurst(
    {
      evidenceDir: workFailDir,
      desiredSha,
      actor: 'SEAT-GUARDIAN',
      startedAt,
      cleanupEndedAt,
      vms,
      work: { provider: 'aws', kind: 'pregate', workRef: `pr:sim-wf-${ctx.seed}` },
      policy,
    },
    simDevice(ctx.seed),
    workWriteFailIo,
  );
  if (vWork.status !== 'failed' || vWork.label !== '실패' || vWork.failureKind !== 'write-work-receipt') {
    return fail('work-write-injection', vWork);
  }

  const stopFailDir = join(ctx.universeRoot, `burst-stopfail-s${ctx.seed}-${ctx.engine}`);
  const stopFailPaths = cleanupVmBurstPaths(stopFailDir);
  const stopWriteFailIo: CleanupVmBurstIo = {
    ...baseIo,
    writeReceipt(p, content) {
      if (p === stopFailPaths.stop.gcp) throw new Error('injected stop write failure');
      baseIo.writeReceipt(p, content);
    },
  };
  const vStop = await runCleanupVmBurst(
    {
      evidenceDir: stopFailDir,
      desiredSha,
      actor: 'SEAT-GUARDIAN',
      startedAt,
      cleanupEndedAt,
      vms,
      work: { provider: 'gcp', kind: 'check', workRef: `pr:sim-sf-${ctx.seed}` },
      policy,
    },
    simDevice(ctx.seed),
    stopWriteFailIo,
  );
  if (vStop.status !== 'failed' || vStop.label !== '실패' || vStop.failureKind !== 'write-stop-receipt') {
    return fail('stop-write-injection', vStop);
  }

  ctx.recorder.event('cleanup-vm-burst:pass', {
    seed: ctx.seed,
    engine: ctx.engine,
    stopReason: wantReason,
    estUsd: ok.allocReceipt.estUsd,
    withinCap: ok.allocReceipt.withinCap,
    bundle: ok.bundleText,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLEANUP-VM-BURST-STANDBY',
    title: 'host cleanup standby gcp+aws VM burst: golden-image sanitize READY, work PASS, <=3h stop, alloc cost & read/write failure injections',
    engines: ['legacy', 'graph'],
    run: runScene,
  },
];
