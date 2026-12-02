// SIM-WORLD supervisors · MACROPHAGE-HYGIENE-MERGE (0.4.8 P2):
// Verifies legacy trigger retirement (rc=0) and isolated test-universe disk + worktree + orphan-PTY
// cleanup under the unified YAML macrophage hygiene policy across seeds 1-5 on legacy & graph engines.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createFilesystemHygieneActuators,
  loadMacrophageHygienePolicy,
  retireAbsorbedLegacyTriggers,
  runMacrophageHygienePass,
} from '../../../kit/reap/hygiene.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMacrophageHygieneMerge(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadMacrophageHygienePolicy();
  const retireReceipt = retireAbsorbedLegacyTriggers(
    {
      cronLines: [
        '0 * * * * /usr/local/bin/tmp-gc.sh',
        '30 3 * * * /usr/local/bin/wt-hygiene.sh',
        '0 4 * * * /usr/local/bin/host-gc.sh',
      ],
      launchdLabels: ['com.elanous.host-orphan-pty-sweep'],
    },
    policy,
    {
      retireCronLine: () => 0,
      bootoutLaunchd: () => 0,
    },
  );
  if (!retireReceipt.ok || retireReceipt.retired.length !== policy.absorbedTriggers.length) {
    return fail('legacy-trigger-retire-failed', retireReceipt);
  }

  const staleTmp = join(ctx.universeRoot, `tmp-s${ctx.seed}`);
  const cleanWt = join(ctx.universeRoot, `wt-clean-s${ctx.seed}`);
  const dirtyWt = join(ctx.universeRoot, `wt-dirty-s${ctx.seed}`);
  const cacheDir = join(ctx.universeRoot, `cache-s${ctx.seed}`);
  for (const dir of [staleTmp, cleanWt, dirtyWt, cacheDir]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'marker.txt'), `seed-${ctx.seed}`, 'utf8');
  }

  const now = new Date(Date.UTC(2026, 11, 1, policy.maintenanceWindow.startHourUtc + 1, ctx.seed));
  const receipt = runMacrophageHygienePass(
    {
      now,
      diskUsedPct: policy.tmpGc.maxDiskUsedPct - 5,
      tmpEntries: [{ path: staleTmp, ageHours: policy.tmpGc.staleAgeHours + ctx.seed, bytes: 1024 * ctx.seed }],
      worktrees: [
        { path: cleanWt, branch: `feat/old-${ctx.seed}`, clean: true, ageDays: policy.wtHygiene.staleDays + ctx.seed, underAllowedRoot: true },
        { path: dirtyWt, branch: `feat/wip-${ctx.seed}`, clean: false, ageDays: policy.wtHygiene.staleDays + ctx.seed, underAllowedRoot: true },
      ],
      worktreeCursorFile: join(ctx.universeRoot, 'wt-hygiene-cursor.json'),
      ptyCandidates: [
        { pid: 50000 + ctx.seed, ppid: 1, state: 'S', executable: 'zsh', ageHours: policy.hostOrphanPty.orphanShellMinAgeHours + ctx.seed, command: 'zsh' },
      ],
      hostGcEntries: [{ path: cacheDir, ageDays: policy.hostGc.staleCacheDays + ctx.seed, bytes: 512 * ctx.seed }],
    },
    policy,
    createFilesystemHygieneActuators(() => true),
  );

  if (existsSync(staleTmp) || existsSync(cleanWt) || existsSync(cacheDir) || !existsSync(dirtyWt)) {
    return fail('filesystem-hygiene-postcondition-failed', receipt);
  }
  if (receipt.reapedPids.length !== 1 || receipt.skippedDirtyWorktrees.length !== 1) {
    return fail('hygiene-receipt-counts-mismatch', receipt);
  }

  ctx.recorder.event('sim:macrophage-hygiene-merge', {
    seed: ctx.seed,
    engine: ctx.engine,
    retiredTriggers: retireReceipt.retired.length,
    freedBytes: receipt.freedBytes,
    prunedWorktrees: receipt.prunedWorktrees.length,
    reapedPids: receipt.reapedPids,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MACROPHAGE-HYGIENE-MERGE',
    title: 'MACROPHAGE-HYGIENE-MERGE verifies rc=0 legacy trigger retirement and isolated disk/worktree/orphan-PTY cleanup across seeds 1-5',
    run: runMacrophageHygieneMerge,
  },
];
