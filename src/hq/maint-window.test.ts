import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease } from './lease.js';
import type { HqMovePorts } from './promote.js';
import {
  checkMaintWindowAllowed,
  HQ_MAINT_GRAPH_PATH,
  loadHqMaintWindowPolicy,
  planGitRefCleanup,
  planWorktreeCleanup,
  runHqMaintWindowGraph,
  type GitRefEntry,
  type WorktreeEntry,
} from './maint-window.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const PRIMARY = 'hq-primary';
const STANDBY = 'hq-standby';

describe('HQ-DAILY-MAINT-WINDOW', () => {
  test('graphs/hq/maint-window.yaml and graphs/policies/hq-maint-window.yaml parse cleanly', () => {
    const policy = loadHqMaintWindowPolicy();
    expect(policy.owner).toBe('GUARDIAN');
    expect(policy.primaryHost).toBe(PRIMARY);
    expect(policy.standbyHost).toBe(STANDBY);
    expect(policy.promoteMode).toBe('partial-planned');

    const parsed = parseGraphTemplateYaml(readFileSync(HQ_MAINT_GRAPH_PATH, 'utf8'), HQ_MAINT_GRAPH_PATH);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.graphId).toBe('hq-maint-window');
    expect(parsed.template?.entryNode).toBe('window-guard');
    expect(parsed.template?.terminalNodes).toEqual(['done', 'failed']);
  });

  test('blackout window guard avoids rehearsal (22:00 KST) and cut/publish (04:00 KST) while allowing 14:30 KST', () => {
    const policy = loadHqMaintWindowPolicy();
    expect(checkMaintWindowAllowed(policy, new Date('2026-12-01T05:30:00Z')).allowed).toBe(true);
    const reh = checkMaintWindowAllowed(policy, new Date('2026-12-01T13:00:00Z'));
    expect(reh.allowed).toBe(false);
    if (!reh.allowed) expect(reh.blockedByWindow).toBe('rehearsal');
    const cut = checkMaintWindowAllowed(policy, new Date('2026-12-01T19:00:00Z'));
    expect(cut.allowed).toBe(false);
    if (!cut.allowed) expect(cut.blockedByWindow).toBe('cut-and-publish');
  });

  test('guarded worktree and git-ref planners prune merged/orphan items while strictly protecting open PRs, active runs, and main', () => {
    const policy = loadHqMaintWindowPolicy();
    const wts: WorktreeEntry[] = [
      { path: '/wt/merged-1', branch: 'hand/merged-1', merged: true, orphan: false },
      { path: '/wt/orphan-1', branch: null, merged: false, orphan: true },
      { path: '/wt/open-pr', branch: 'hand/open-pr', merged: true, orphan: false },
      { path: '/wt/active-run', branch: 'hand/active-run', merged: true, orphan: false },
      { path: '/wt/wip', branch: 'hand/wip', merged: false, orphan: false },
    ];
    const wtPlan = planWorktreeCleanup(wts, {
      openPrBranches: new Set(['hand/open-pr']),
      activeRunPaths: new Set(['/wt/active-run']),
      policy: policy.worktreeCleanup,
    });
    expect(wtPlan.removable.map(w => w.path)).toEqual(['/wt/merged-1', '/wt/orphan-1']);
    expect(wtPlan.protectedEntries.map(p => `${p.entry.path}:${p.reason}`)).toEqual([
      '/wt/open-pr:open-pr',
      '/wt/active-run:active-run',
      '/wt/wip:unmerged-active',
    ]);

    const refs: GitRefEntry[] = [
      { name: 'refs/heads/main', merged: true, stale: true },
      { name: 'refs/remotes/origin/hand/merged-old', merged: true, stale: true },
      { name: 'refs/remotes/origin/hand/open-pr', merged: true, stale: true },
      { name: 'refs/heads/hand/active-wt', merged: true, stale: true },
      { name: 'refs/train/41999', merged: true, stale: true },
    ];
    const refPlan = planGitRefCleanup(refs, {
      openPrRefs: new Set(['refs/remotes/origin/hand/open-pr']),
      activeWorktreeRefs: new Set(['refs/heads/hand/active-wt']),
      queuedTrainRefs: new Set(['refs/train/41999']),
      policy: policy.gitRefCleanup,
    });
    expect(refPlan.removable.map(r => r.name)).toEqual(['refs/remotes/origin/hand/merged-old']);
    expect(refPlan.protectedRefs.map(p => `${p.entry.name}:${p.reason}`)).toEqual([
      'refs/heads/main:main-ref',
      'refs/remotes/origin/hand/open-pr:open-pr',
      'refs/heads/hand/active-wt:active-worktree',
      'refs/train/41999:queued-train',
    ]);
  });

  test('E4 sim-universe round-trip: promote(standby) -> guarded worktree & ref cleanup -> handback(primary) with before/after receipts, 0 loss, lease=primary', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-maint-e4-'));
    temps.push(dir);
    let nowSec = 1_796_000_000;
    const ttlSeconds = 1500; // 출처: 내부 문서 `CONDUCTOR` (lease TTL)
    const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => nowSec);
    store.cas(null, serializeLease({ holder: PRIMARY, generation: 1, acquiredAt: nowSec, renewedAt: nowSec, ttlSeconds }));

    const policy = loadHqMaintWindowPolicy();
    let wts: WorktreeEntry[] = [
      { path: '/wt/merged-1', branch: 'hand/m1', merged: true, orphan: false },
      { path: '/wt/orphan-1', branch: null, merged: false, orphan: true },
      { path: '/wt/open-pr', branch: 'hand/open', merged: true, orphan: false },
      { path: '/wt/running', branch: 'hand/run', merged: true, orphan: false },
    ];
    let refs: GitRefEntry[] = [
      { name: 'refs/heads/main', merged: true, stale: true },
      { name: 'refs/remotes/origin/hand/stale-1', merged: true, stale: true },
      { name: 'refs/remotes/origin/hand/stale-2', merged: true, stale: true },
      { name: 'refs/remotes/origin/hand/open', merged: true, stale: true },
    ];
    const hostMail: Record<string, string[]> = { [PRIMARY]: ['m1', 'm2', 'm3'], [STANDBY]: [] };

    const makeMovePorts = (from: string, to: string): HqMovePorts => ({
      preflight: () => {
        const cur = parseLease(store.read().raw);
        return cur?.holder === from
          ? { ok: true, measurement: `holder=${cur.holder} gen=${cur.generation}` }
          : { ok: false, measurement: `expected ${from} got ${cur?.holder ?? 'none'}` };
      },
      finalSync: () => {
        hostMail[to] = [...hostMail[from]!];
        return { ok: true, measurement: `synced mail=${hostMail[to]!.length}` };
      },
      leaseSwitch: () => {
        const raw1 = store.read().raw;
        const cur = parseLease(raw1);
        if (!cur) return { ok: false, measurement: 'no lease' };
        const rel = decideRelease(cur, from, { holder: cur.holder, generation: cur.generation });
        if (!rel.ok || !store.cas(raw1, serializeLease(rel.next))) return { ok: false, measurement: 'release failed' };
        nowSec += 10;
        const raw2 = store.read().raw;
        const acq = decideAcquire(parseLease(raw2), to, nowSec, ttlSeconds);
        if (!acq.ok || !store.cas(raw2, serializeLease(acq.next))) return { ok: false, measurement: 'acquire failed' };
        return { ok: true, measurement: `lease -> ${to} gen=${acq.next.generation}` };
      },
      promoteServices: () => ({ ok: true, measurement: `services active on ${to}` }),
      verify: () => {
        const cur = parseLease(store.read().raw);
        return cur?.holder === to
          ? { ok: true, measurement: `verified holder=${to}` }
          : { ok: false, measurement: 'verify mismatch' };
      },
      reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
      rollback: () => ({ ok: true, measurement: 'rollback noop' }),
    });

    const res = await runHqMaintWindowGraph({
      policy,
      runsRoot: join(dir, 'runs'),
      now: () => new Date('2026-12-01T05:30:00Z'),
      ports: {
        promoteMovePorts: makeMovePorts(PRIMARY, STANDBY),
        handbackMovePorts: makeMovePorts(STANDBY, PRIMARY),
        cleanWorktrees: ({ policy: p }) => {
          const before = wts.length;
          const plan = planWorktreeCleanup(wts, {
            openPrBranches: new Set(['hand/open']),
            activeRunPaths: new Set(['/wt/running']),
            policy: p.worktreeCleanup,
          });
          const rmSet = new Set(plan.removable.map(w => w.path));
          wts = wts.filter(w => !rmSet.has(w.path));
          return {
            ok: true,
            before,
            after: wts.length,
            removed: [...rmSet],
            protectedCount: plan.protectedEntries.length,
            measurement: 'pruned merged+orphan',
          };
        },
        cleanGitRefs: ({ policy: p }) => {
          const before = refs.length;
          const plan = planGitRefCleanup(refs, {
            openPrRefs: new Set(['refs/remotes/origin/hand/open']),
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
            measurement: 'remote prune + repack + stale refs cleaned',
          };
        },
        readLeaseHolder: () => parseLease(store.read().raw)?.holder ?? null,
      },
    });

    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(false);
    expect(res.path).toEqual(['window-guard', 'promote-planned', 'maint-worktrees', 'maint-git-refs', 'handback-primary', 'done']);
    expect(res.worktrees).toEqual({ before: 4, after: 2, removed: ['/wt/merged-1', '/wt/orphan-1'], protectedCount: 2 });
    expect(res.refs).toEqual({
      before: 4,
      after: 2,
      deleted: ['refs/remotes/origin/hand/stale-1', 'refs/remotes/origin/hand/stale-2'],
      protectedCount: 2,
      remotePruned: true,
      repacked: true,
    });
    expect(res.finalLeaseHolder).toBe(PRIMARY);
    expect(hostMail[PRIMARY]).toEqual(['m1', 'm2', 'm3']);
    const ledger = readFileSync(res.ledgerPath, 'utf8');
    expect(ledger).toContain('worktrees 4->2');
    expect(ledger).toContain('refs 4->2');
    expect(ledger).toContain(`leaseHolder=${PRIMARY}`);
  });

  test('blackout window routes cleanly to skipped with 0 lease moves', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-maint-skip-'));
    temps.push(dir);
    let moved = false;
    const res = await runHqMaintWindowGraph({
      runsRoot: join(dir, 'runs'),
      now: () => new Date('2026-12-01T19:00:00Z'),
      ports: {
        promoteMovePorts: {
          preflight: () => { moved = true; return { ok: true, measurement: '' }; },
          finalSync: () => ({ ok: true, measurement: '' }),
          leaseSwitch: () => ({ ok: true, measurement: '' }),
          promoteServices: () => ({ ok: true, measurement: '' }),
          verify: () => ({ ok: true, measurement: '' }),
          reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
          rollback: () => ({ ok: true, measurement: '' }),
        },
        handbackMovePorts: {
          preflight: () => ({ ok: true, measurement: '' }),
          finalSync: () => ({ ok: true, measurement: '' }),
          leaseSwitch: () => ({ ok: true, measurement: '' }),
          promoteServices: () => ({ ok: true, measurement: '' }),
          verify: () => ({ ok: true, measurement: '' }),
          reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
          rollback: () => ({ ok: true, measurement: '' }),
        },
        cleanWorktrees: () => ({ ok: true, before: 0, after: 0, removed: [], protectedCount: 0, measurement: '' }),
        cleanGitRefs: () => ({ ok: true, before: 0, after: 0, deleted: [], protectedCount: 0, remotePruned: false, repacked: false, measurement: '' }),
        readLeaseHolder: () => PRIMARY,
      },
    });
    expect(res.skipped).toBe(true);
    expect(res.path).toEqual(['window-guard', 'done']);
    expect(moved).toBe(false);
    expect(res.finalLeaseHolder).toBe(PRIMARY);
  });
});
