// SIM-WORLD supervisors · HQ-DAILY-MAINT-WINDOW (0.4.3 P0 · GUARDIAN):
// Proves the full daily HQ maintenance window round-trip: blackout avoidance -> planned promote
// to standby -> guarded worktree & git-ref cleanup (protecting open PRs & active runs) -> handback
// to primary HQ host with before/after receipts, 0 data loss, and final lease holder === primary.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease } from '../../../hq/lease.js';
import type { HqMovePorts } from '../../../hq/promote.js';
import {
  loadHqMaintWindowPolicy,
  planGitRefCleanup,
  planWorktreeCleanup,
  runHqMaintWindowGraph,
  type GitRefEntry,
  type WorktreeEntry,
} from '../../../hq/maint-window.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneDailyMaintWindow(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadHqMaintWindowPolicy();
  const primary = policy.primaryHost;
  const standby = policy.standbyHost;
  const ttlSeconds = 1500; // 출처: 내부 문서 `CONDUCTOR` (lease TTL)
  const seed = ctx.seed;
  {
    const dir = join(ctx.universeRoot, `maint-win-${seed}`);
    mkdirSync(dir, { recursive: true });
    let nowSec = 1_796_000_000 + seed * 100;
    const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => nowSec);
    store.cas(null, serializeLease({ holder: primary, generation: 1, acquiredAt: nowSec, renewedAt: nowSec, ttlSeconds }));

    let wts: WorktreeEntry[] = [
      { path: `/wt/s${seed}-merged-1`, branch: `hand/s${seed}-m1`, merged: true, orphan: false },
      { path: `/wt/s${seed}-orphan-1`, branch: null, merged: false, orphan: true },
      { path: `/wt/s${seed}-open-pr`, branch: `hand/s${seed}-open`, merged: true, orphan: false },
      { path: `/wt/s${seed}-active-run`, branch: `hand/s${seed}-run`, merged: true, orphan: false },
    ];
    let refs: GitRefEntry[] = [
      { name: 'refs/heads/main', merged: true, stale: true },
      { name: `refs/remotes/origin/hand/s${seed}-stale-1`, merged: true, stale: true },
      { name: `refs/remotes/origin/hand/s${seed}-stale-2`, merged: true, stale: true },
      { name: `refs/remotes/origin/hand/s${seed}-open`, merged: true, stale: true },
    ];
    const mail: Record<string, string[]> = { [primary]: [`s${seed}-a`, `s${seed}-b`], [standby]: [] };

    const makeMovePorts = (from: string, to: string): HqMovePorts => ({
      preflight: () => {
        const cur = parseLease(store.read().raw);
        return cur?.holder === from ? { ok: true, measurement: `holder=${cur.holder}` } : { ok: false, measurement: 'holder-mismatch' };
      },
      finalSync: () => {
        mail[to] = [...mail[from]!];
        return { ok: true, measurement: `synced=${mail[to]!.length}` };
      },
      leaseSwitch: () => {
        const raw1 = store.read().raw;
        const cur = parseLease(raw1);
        if (!cur) return { ok: false, measurement: 'no-lease' };
        const rel = decideRelease(cur, from, { holder: cur.holder, generation: cur.generation });
        if (!rel.ok || !store.cas(raw1, serializeLease(rel.next))) return { ok: false, measurement: 'rel-fail' };
        nowSec += 10;
        const raw2 = store.read().raw;
        const acq = decideAcquire(parseLease(raw2), to, nowSec, ttlSeconds);
        if (!acq.ok || !store.cas(raw2, serializeLease(acq.next))) return { ok: false, measurement: 'acq-fail' };
        return { ok: true, measurement: `lease=${to}` };
      },
      promoteServices: () => ({ ok: true, measurement: `services=${to}` }),
      verify: () => (parseLease(store.read().raw)?.holder === to ? { ok: true, measurement: `ok=${to}` } : { ok: false, measurement: 'verify-fail' }),
      reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
      rollback: () => ({ ok: true, measurement: 'noop' }),
    });

    const res = await runHqMaintWindowGraph({
      policy,
      runsRoot: join(dir, 'runs'),
      now: () => new Date('2026-12-01T05:30:00Z'),
      ports: {
        promoteMovePorts: makeMovePorts(primary, standby),
        handbackMovePorts: makeMovePorts(standby, primary),
        cleanWorktrees: ({ policy: p }) => {
          const before = wts.length;
          const plan = planWorktreeCleanup(wts, {
            openPrBranches: new Set([`hand/s${seed}-open`]),
            activeRunPaths: new Set([`/wt/s${seed}-active-run`]),
            policy: p.worktreeCleanup,
          });
          const rmSet = new Set(plan.removable.map(w => w.path));
          wts = wts.filter(w => !rmSet.has(w.path));
          return { ok: true, before, after: wts.length, removed: [...rmSet], protectedCount: plan.protectedEntries.length, measurement: 'ok' };
        },
        cleanGitRefs: ({ policy: p }) => {
          const before = refs.length;
          const plan = planGitRefCleanup(refs, {
            openPrRefs: new Set([`refs/remotes/origin/hand/s${seed}-open`]),
            activeWorktreeRefs: new Set(),
            queuedTrainRefs: new Set(),
            policy: p.gitRefCleanup,
          });
          const delSet = new Set(plan.removable.map(r => r.name));
          refs = refs.filter(r => !delSet.has(r.name));
          return {
            ok: true,
            before,
            after: refs.length,
            deleted: [...delSet],
            protectedCount: plan.protectedRefs.length,
            remotePruned: true,
            repacked: true,
            measurement: 'ok',
          };
        },
        readLeaseHolder: () => parseLease(store.read().raw)?.holder ?? null,
      },
    });

    if (!res.ok) return fail('maint-window-ok', `seed ${seed}: status=${res.graphStatus}`);
    if (res.finalLeaseHolder !== primary) return fail('final-lease-primary', `seed ${seed}: holder=${res.finalLeaseHolder}`);
    if (!res.worktrees || res.worktrees.before !== 4 || res.worktrees.after !== 2 || res.worktrees.protectedCount !== 2) {
      return fail('worktree-receipt', `seed ${seed}: ${JSON.stringify(res.worktrees)}`);
    }
    if (!res.refs || res.refs.before !== 4 || res.refs.after !== 2 || res.refs.protectedCount !== 2) {
      return fail('ref-receipt', `seed ${seed}: ${JSON.stringify(res.refs)}`);
    }
    if (mail[primary]!.length !== 2) return fail('zero-data-loss', `seed ${seed}: mail=${mail[primary]!.length}`);
    ctx.recorder.event('sup:hq-daily-maint-window', { seed, worktrees: res.worktrees, refs: res.refs, finalLeaseHolder: res.finalLeaseHolder });
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'HQ-DAILY-MAINT-WINDOW',
    title: 'HQ-DAILY-MAINT-WINDOW: planned promote(standby) -> guarded worktree & ref cleanup -> handback(primary) with receipts and 0 loss',
    run: sceneDailyMaintWindow,
  },
];
