// SIM-WORLD guardian · GUARDIAN-STABLE (0.4.2 P0):
// 1. GUARDIAN-STABLE-24H           — 24h virtual clock real guardian pulse: KPI 7 rows measured (0 unknown) · CODE-BODY-TO-KIND 7/7 shared kinds · execution permission verdicts.
// 2. GUARDIAN-STABLE-6FAULTS       — 6 synthetic resource faults (host · disk · network · credential-expiry · quota · cost) → each 1 repair or ✋ (0 paid-VM auto-launch).
// 3. GUARDIAN-STABLE-FAILURE-PATHS — 4 mandatory failure paths (read-fail · write-fail · concurrent faults · mid-run restart) + empty/large edges.
import { join } from 'node:path';
import {
  runGuardianFailurePaths,
  runGuardianSixFaults,
  runGuardianStable24h,
  type GuardianSimEngine,
} from '../../../kit/guardian-stable/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});
const engineOf = (ctx: SimWorldScenarioContext): GuardianSimEngine => (ctx.engine === 'graph' ? 'graph' : 'legacy');

export const guardianStableScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-STABLE-24H',
    title: '24h virtual clock: real guardian pulse measures all 7 KPI rows (0 unknown), verifies 7/7 CODE-BODY-TO-KIND shared kinds, and enforces execution permission verdicts',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const engine = engineOf(ctx);
      const receipt = runGuardianStable24h({
        root: ctx.universeRoot,
        seed: ctx.seed,
        engine,
        receiptPath: join(ctx.universeRoot, 'guardian-stable-24h.receipt.json'),
      });
      ctx.recorder.event('guardian:stable-24h', {
        engine: receipt.engine,
        seed: receipt.seed,
        hours: receipt.hours,
        ticks: receipt.ticks,
        kpiMeasuredCount: receipt.kpiMeasuredCount,
        kpiUnknownCount: receipt.kpiUnknownCount,
        kpis: receipt.kpiRows.map((k) => ({ agent: k.agent, ok: k.ok })),
        kindSharedCount: receipt.kindConversion.sharedCount,
        kindTotal: receipt.kindConversion.total,
        permissions: receipt.permissions.map((p) => ({ action: p.action, level: p.level, allowed: p.allowed, verdict: p.verdict })),
      });
      if (!receipt.ok) return fail('guardian-stable-24h', receipt);
      return { ok: true };
    },
  },
  {
    id: 'GUARDIAN-STABLE-6FAULTS',
    title: '6 resource faults (host · disk · network · credential-expiry · quota · cost) → each yields 1 repair or ✋ with 0 auto paid-VM launch',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const engine = engineOf(ctx);
      const receipt = runGuardianSixFaults({
        root: ctx.universeRoot,
        seed: ctx.seed,
        engine,
        receiptPath: join(ctx.universeRoot, 'guardian-stable-6faults.receipt.json'),
      });
      ctx.recorder.event('guardian:stable-6faults', {
        engine: receipt.engine,
        seed: receipt.seed,
        allHandled: receipt.allHandled,
        autoPaidVmLaunched: receipt.autoPaidVmLaunched,
        faults: receipt.faults.map((f) => ({
          fault: f.fault,
          sub: f.sub,
          repaired: f.repaired,
          escalated: f.escalated,
          outcome: f.outcome,
          permissionVerdict: f.permission.verdict,
        })),
      });
      if (!receipt.allHandled) return fail('guardian-stable-6faults', receipt);
      return { ok: true };
    },
  },
  {
    id: 'GUARDIAN-STABLE-FAILURE-PATHS',
    title: '4 mandatory failure paths (read-fail · write-fail · concurrent faults · mid-run restart) + empty/large edges all record deterministic outcomes',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const engine = engineOf(ctx);
      const receipt = runGuardianFailurePaths({
        root: ctx.universeRoot,
        seed: ctx.seed,
        engine,
        receiptPath: join(ctx.universeRoot, 'guardian-stable-failpaths.receipt.json'),
      });
      ctx.recorder.event('guardian:stable-failpaths', {
        engine: receipt.engine,
        seed: receipt.seed,
        readFailOk: receipt.readFail.ok,
        writeFailOk: receipt.writeFail.ok,
        writeFailed: receipt.writeFail.writeFailed,
        concurrentOk: receipt.concurrent.ok,
        concurrentRecorded: receipt.concurrent.faultsRecorded,
        restartOk: receipt.restart.ok,
        preKpiMeasured: receipt.restart.preKpiMeasured,
        postKpiMeasured: receipt.restart.postKpiMeasured,
        edges: receipt.edges,
      });
      if (!receipt.ok) return fail('guardian-stable-failpaths', receipt);
      return { ok: true };
    },
  },
];
