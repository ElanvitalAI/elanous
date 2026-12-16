/**
 * SIM-WORLD scenario: NEXUS-UPGRADE-AUTHORITY-HANDOFF
 * Right after a Nexus upgrade switch the retiring worker dies. Its queued/running app-job records must not wait forever:
 * the warming worker leaves them alone while the predecessor lives, and the supervisor hands it recovery authority once
 * the predecessor writer is confirmed fenced. Real path: createAppJobs(startup: 'warming').adoptOrphans ⊕ predecessorWriterFenced
 * on a real SQLite ledger. Doubles: a temporary directory and a stand-in predecessor child process only.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppJobLedger, createAppJobs, predecessorWriterFenced } from '../../../nexus/apps/app-jobs.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const SLUG = 'sim-handoff-app';
const AT = '2026-12-11T00:00:00.000Z';
const jobId = (seed: number, n: number) => `00000000-0000-4000-8000-${String(seed * 100 + n).padStart(12, '0')}`;

async function runNexusUpgradeAuthorityHandoffSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const dir = mkdtempSync(join(tmpdir(), `sim-nexus-authority-s${seed}-`));
  const predecessor = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1 << 30)'], { stdout: 'ignore', stderr: 'ignore' });
  try {
    const path = join(dir, 'app-generation-jobs.sqlite');
    const old = createAppJobLedger(path);
    old.create({ id: jobId(seed, 1), appSlug: SLUG, now: AT });
    old.create({ id: jobId(seed, 2), appSlug: SLUG, now: AT });
    old.transition({ appSlug: SLUG, jobId: jobId(seed, 2), status: 'running', now: AT });
    old.close();

    const ledger = createAppJobLedger(path);
    const warming = createAppJobs({ ledger, startup: 'warming', saveResult: async () => undefined, now: () => new Date(AT) });
    const liveAtBoot = ledger.active().map(r => r.status).join(',');
    const whileAlive = warming.adoptOrphans?.(predecessorWriterFenced(predecessor.pid));

    predecessor.kill('SIGKILL');
    await predecessor.exited;
    const afterKill = warming.adoptOrphans?.(predecessorWriterFenced(predecessor.pid));
    const settled = [1, 2].map(n => ledger.get({ appSlug: SLUG, jobId: jobId(seed, n) }));
    warming.close();

    const exclusivePath = join(dir, 'exclusive.sqlite');
    const seedLedger = createAppJobLedger(exclusivePath);
    seedLedger.create({ id: jobId(seed, 3), appSlug: SLUG, now: AT });
    seedLedger.close();
    const exclusiveLedger = createAppJobLedger(exclusivePath);
    const exclusive = createAppJobs({ ledger: exclusiveLedger, saveResult: async () => undefined, now: () => new Date(AT) });
    const exclusiveStatus = exclusiveLedger.get({ appSlug: SLUG, jobId: jobId(seed, 3) })?.status;
    const exclusiveHasAdopt = typeof exclusive.adoptOrphans === 'function';
    exclusive.close();

    const checks = {
      warmingLeavesLiveWork: liveAtBoot === 'queued,running',
      deferredWhileAlive: whileAlive?.status === 'deferred' && whileAlive.reason === 'predecessor-writer-alive' && whileAlive.failedJobIds.length === 0,
      recoveredAfterKill: afterKill?.status === 'recovered' && afterKill.reason === 'predecessor-writer-fenced'
        && afterKill.failedJobIds.join(',') === `${jobId(seed, 1)},${jobId(seed, 2)}`,
      orphansTerminal: settled.every(r => r?.status === 'failed' && r.errorCode === 'provider-failed'),
      exclusiveUnchanged: exclusiveStatus === 'failed' && !exclusiveHasAdopt,
    };
    if (!Object.values(checks).every(Boolean)) {
      return { ok: false, reason: 'nexus-upgrade-authority-handoff-failed', diff: JSON.stringify({ checks, whileAlive, afterKill }) };
    }
    ctx.recorder.event('sup:nexus-upgrade-authority-handoff', { seed, deferred: whileAlive?.reason, recovered: afterKill?.failedJobIds.length });
    return { ok: true };
  } finally {
    predecessor.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'NEXUS-UPGRADE-AUTHORITY-HANDOFF',
    title: 'NEXUS-UPGRADE-AUTHORITY-HANDOFF: warming worker adopts orphaned queued/running jobs once the predecessor is fenced',
    run: runNexusUpgradeAuthorityHandoffSim,
  },
];
