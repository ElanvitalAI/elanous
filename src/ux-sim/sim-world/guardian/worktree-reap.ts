// WORKTREE-CHURN-FSEVENTS — SimWorld verification for guardian maintenance worktree reclamation:
// reclaims idle, clean, merged (ancestor, squash, or merged PR head), aged worktrees via `git worktree remove`
// according to graphs/policies/guardian-world-rows.yaml, while preserving dirty, live-process, unmerged,
// young, locked, and seat-root trees across dry/apply ticks and world-rows recovery.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  listWorktrees,
  reclaimWorktrees,
  worktreeReclaimLedger,
  type ReclaimRun,
} from '../../../kit/reap/worktree-reclaim.js';
import {
  parseWorldRowsPolicy,
  worldRows,
  type WorldInput,
  type WorldRowsPolicy,
} from '../../../kit/res-organs/world-rows.js';
import { DEFAULT_MAINTENANCE_POLICY, POOL, runMaintenanceTick } from '../../../guardian-agent/maintenance.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const MS_PER_HOUR = 3_600_000;
const POLICY_REL = '../../../../graphs/policies/guardian-world-rows.yaml';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function runGit(cwd: string, args: readonly string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${r.status}): ${r.stderr || r.stdout}`);
  }
  return String(r.stdout ?? '').trim();
}

function backdateTree(treePath: string, mtimeMs: number): void {
  const sec = mtimeMs / 1000;
  utimesSync(treePath, sec, sec);
  const dotGit = join(treePath, '.git');
  try {
    const gd = /^gitdir: (.+)$/mu.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    if (gd) {
      for (const f of ['index', 'HEAD']) {
        try { utimesSync(join(gd, f), sec, sec); } catch { /* optional */ }
      }
    }
  } catch { /* main checkout */ }
}

function calmWorld(nowMs: number, wtTotal: number): WorldInput {
  const ago = (m: number): string => new Date(nowMs - m * 60_000).toISOString();
  const later = (m: number): string => new Date(nowMs + m * 60_000).toISOString();
  return {
    desk: { at: ago(2), lanes: [{ lane: 'test-run', queued: 1, room: 4, running: 1 }], asks: [] },
    spotGraph: { lastAt: ago(5), deferred: null },
    hosts: [
      { host: 'hq-1', spot: false, hq: true, state: 'active', health: 'ready', lastSeenAt: ago(1), probed: true, leaseState: null, load1: 4, ncpu: 10, onboard: null },
      { host: 'gate-1', spot: false, hq: false, state: 'active', health: 'ready', lastSeenAt: ago(1), probed: true, leaseState: null, load1: 2, ncpu: 8, onboard: null },
    ],
    accounts: {
      usageAt: ago(2),
      usage: [{ provider: 'codex', account: 'acct-b', usedPct: 22 }],
      leases: [{ host: 'gate-1', provider: 'codex', account: 'acct-b', expiresAt: later(600) }],
    },
    clamps: [],
    registryDrift: 0,
    nowMs,
    pipeline: { at: ago(10), measures: { lands_60m: 30, pregate_greens_30m: 8, review_results_30m: 3 } },
    ticks: [
      { graph: 'train-manager-agent', lastDoneAt: ago(2), lastStatus: 'done', lastError: null },
      { graph: 'judge-butler', lastDoneAt: ago(3), lastStatus: 'done', lastError: null },
      { graph: 'pipeline-check', lastDoneAt: ago(4), lastStatus: 'done', lastError: null },
      { graph: 'guardian-spot-workers', lastDoneAt: ago(3), lastStatus: 'done', lastError: null },
      { graph: 'dsp-agent', lastDoneAt: ago(3), lastStatus: 'done', lastError: null },
    ],
    bodies: { sweptAt: ago(5), kinds: { run: { live: 2, zombie: 0, unregistered: 0, noOwner: 0 } } },
    worktrees: { total: wtTotal, byRoot: { 'hands/wt': wtTotal } },
  };
}

function setupRepoFixture(root: string, seed: number, policy: WorldRowsPolicy, nowMs: number) {
  const repoGit = join(root, 'repo.git');
  const seedTree = join(root, 'seed-main');
  const wtRoot = join(root, 'hands', 'wt');
  const seatRoot = join(root, 'seats', 'OP');
  const stateRoot = join(root, 'state');
  mkdirSync(root, { recursive: true });
  mkdirSync(wtRoot, { recursive: true });

  runGit(root, ['init', '--bare', repoGit]);
  runGit(root, ['init', seedTree]);
  runGit(seedTree, ['checkout', '-b', 'main']);
  writeFileSync(join(seedTree, 'base.txt'), `base-${seed}\n`);
  writeFileSync(join(seedTree, 'squash.txt'), 'init\n');
  writeFileSync(join(seedTree, 'pr.txt'), 'v0\n');
  writeFileSync(join(seedTree, '.gitignore'), 'log/\nnode_modules/\nseat-notes/\n');
  runGit(seedTree, ['add', '.']);
  runGit(seedTree, ['commit', '-m', 'base commit']);
  runGit(seedTree, ['remote', 'add', 'origin', repoGit]);
  runGit(seedTree, ['push', 'origin', 'main']);
  const cBase = runGit(seedTree, ['rev-parse', 'HEAD']);

  // Create origin/main ref inside bare repoGit and advance it with squash-equivalent + newer edit on pr.txt
  runGit(repoGit, ['update-ref', policy.worktrees.originMain, cBase]);

  // Branch wt-squash: modifies squash.txt; main later receives identical change (squash merge without ancestry)
  const wtSquash = join(wtRoot, `stale-squash-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-squash-${seed}`, wtSquash, cBase]);
  writeFileSync(join(wtSquash, 'squash.txt'), `squashed-${seed}\n`);
  runGit(wtSquash, ['add', 'squash.txt']);
  runGit(wtSquash, ['commit', '-m', 'squash branch']);

  // Branch wt-pr-merged: modifies pr.txt; later main modifies pr.txt again, PR head stays in mergedHeads
  const wtPrMerged = join(wtRoot, `stale-pr-merged-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-pr-merged-${seed}`, wtPrMerged, cBase]);
  writeFileSync(join(wtPrMerged, 'pr.txt'), `pr-body-${seed}\n`);
  runGit(wtPrMerged, ['add', 'pr.txt']);
  runGit(wtPrMerged, ['commit', '-m', 'pr merged commit']);
  const prMergedHead = runGit(wtPrMerged, ['rev-parse', 'HEAD']);

  // Advance origin/main with squash.txt matching wt-squash and pr.txt changed beyond wt-pr-merged
  writeFileSync(join(seedTree, 'squash.txt'), `squashed-${seed}\n`);
  writeFileSync(join(seedTree, 'pr.txt'), `pr-body-${seed}-later-main-edit\n`);
  runGit(seedTree, ['add', '.']);
  runGit(seedTree, ['commit', '-m', 'advance main']);
  const cMainNew = runGit(seedTree, ['rev-parse', 'HEAD']);
  runGit(seedTree, ['push', 'origin', 'main']);
  runGit(repoGit, ['update-ref', policy.worktrees.originMain, cMainNew]);

  // Add remaining fixture worktrees
  const staleAncestor = join(wtRoot, `stale-ancestor-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-ancestor-${seed}`, staleAncestor, cBase]);
  // ignored leftovers a build or a debug run writes again do not hold the tree
  for (const [dir, file] of [['log', 'debug-1.log'], ['node_modules', 'x.js']] as const) { mkdirSync(join(staleAncestor, dir)); writeFileSync(join(staleAncestor, dir, file), 'x\n'); }
  symlinkSync('debug-1.log', join(staleAncestor, 'log', 'latest'));
  // an ignored file someone wrote does: git calls this tree clean
  const ignoredNotes = join(wtRoot, `ignored-notes-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-ignored-notes-${seed}`, ignoredNotes, cMainNew]);
  mkdirSync(join(ignoredNotes, 'seat-notes')); writeFileSync(join(ignoredNotes, 'seat-notes', 'result.json'), '{}\n');

  runGit(repoGit, ['worktree', 'add', '-b', `seat-op-${seed}`, seatRoot, cMainNew]);

  const dirtyTracked = join(wtRoot, `dirty-tracked-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-dirty-tracked-${seed}`, dirtyTracked, cMainNew]);
  writeFileSync(join(dirtyTracked, 'base.txt'), 'uncommitted tracked edit\n');

  const dirtyUntracked = join(wtRoot, `dirty-untracked-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-dirty-untracked-${seed}`, dirtyUntracked, cMainNew]);
  writeFileSync(join(dirtyUntracked, 'wip-untracked.ts'), 'export const wip = true;\n');

  const liveProc = join(wtRoot, `live-proc-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-live-proc-${seed}`, liveProc, cMainNew]);

  const unmerged = join(wtRoot, `unmerged-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-unmerged-${seed}`, unmerged, cMainNew]);
  writeFileSync(join(unmerged, 'unmerged-feature.ts'), `export const f = ${seed};\n`);
  runGit(unmerged, ['add', 'unmerged-feature.ts']);
  runGit(unmerged, ['commit', '-m', 'unmerged feature']);

  const locked = join(wtRoot, `locked-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-locked-${seed}`, locked, cMainNew]);
  runGit(repoGit, ['worktree', 'lock', '--reason', 'manual hold', locked]);

  const young = join(wtRoot, `young-${seed}`);
  runGit(repoGit, ['worktree', 'add', '-b', `wt-young-${seed}`, young, cMainNew]);

  const staleAgeMs = Math.max(25, policy.worktrees.minAgeH + 2) * MS_PER_HOUR;
  const oldMs = nowMs - staleAgeMs;
  const freshMs = nowMs - Math.max(0.5, policy.worktrees.minAgeH - 0.5) * MS_PER_HOUR;

  for (const wt of [staleAncestor, wtSquash, wtPrMerged, seatRoot, dirtyTracked, dirtyUntracked, ignoredNotes, liveProc, unmerged, locked]) {
    backdateTree(wt, oldMs);
  }
  backdateTree(young, freshMs);

  return {
    repoGit,
    stateRoot,
    seatRoot,
    reclaimable: [staleAncestor, wtSquash, wtPrMerged],
    preserved: [seatRoot, dirtyTracked, dirtyUntracked, ignoredNotes, liveProc, unmerged, locked, young],
    liveProc,
    prMergedHead,
    branchesOfReclaimable: [`wt-ancestor-${seed}`, `wt-squash-${seed}`, `wt-pr-merged-${seed}`],
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKTREE-REAP',
  title: 'Guardian maintenance tick reclaims clean merged stale worktrees via git worktree remove while keeping dirty/live/unmerged/young/locked/seat-root trees',
  async run(ctx) {
    const policyYaml = readFileSync(join(import.meta.dir, POLICY_REL), 'utf8');
    const simDir = join(ctx.universeRoot, `worktree-reap-s${ctx.seed}-${ctx.engine}`);
    const parsed = parseWorldRowsPolicy(policyYaml, { hq: simDir });
    if (parsed.errors.length || !parsed.policy) {
      return fail('policy-parse-failed', parsed.errors.join('; '));
    }
    const policy = parsed.policy;
    const nowMs = Date.parse('2026-12-10T07:00:00Z') + ctx.seed * 60_000;

    try {
      const fx = setupRepoFixture(simDir, ctx.seed, policy, nowMs);
      const wtPolicy = { ...policy.worktrees, repoGit: fx.repoGit, keepPrefixes: [fx.seatRoot] };
      const mergedHeads = new Set([fx.prMergedHead]);

      // 1) Unknown live process CWDs fails closed (reclaims 0)
      const unknownCwds = reclaimWorktrees({
        repoGit: fx.repoGit, originMain: wtPolicy.originMain, stateRoot: fx.stateRoot, policy: wtPolicy,
        apply: true, nowMs, mergedHeads, cwds: () => null,
      });
      if (unknownCwds.removed.length !== 0 || !(unknownCwds.kept['process cwd unknown'] > 0)) {
        return fail('unknown-cwds-not-fail-closed', JSON.stringify(unknownCwds));
      }

      // 1b) A busy machine: nothing is judged or removed, and the row says why. Load that climbs during the pass stops it after the tree in hand.
      const limit = wtPolicy.load1Max;
      if (!limit) return fail('no-load-limit-in-policy', JSON.stringify(wtPolicy));
      const at = { repoGit: fx.repoGit, originMain: wtPolicy.originMain, stateRoot: fx.stateRoot, policy: wtPolicy, apply: true, nowMs, mergedHeads, cwds: () => [`${fx.liveProc}/subdir`] };
      const busy = reclaimWorktrees({ ...at, load1: () => limit, removeWorktree: () => { throw new Error('a busy machine removed a tree'); } });
      if (busy.judged !== 0 || busy.removed.length !== 0 || busy.kept[`load ${limit} or more`] !== busy.total) return fail('busy-machine-worked', JSON.stringify(busy));
      const loads = [limit - 1, limit - 1, limit + 5];
      const climbing = reclaimWorktrees({ ...at, load1: () => loads.shift() ?? limit, removeWorktree: () => true });
      if (climbing.removed.length !== 1 || !(climbing.kept[`load ${limit} or more`]! > 0) || !climbing.next) return fail('climbing-load-did-not-stop', JSON.stringify(climbing));
      const climbedFirst = [limit - 1, limit];
      const none = reclaimWorktrees({ ...at, load1: () => climbedFirst.shift() ?? limit, removeWorktree: () => true });
      if (none.removed.length !== 0) return fail('removed-after-load-climbed', JSON.stringify(none));

      // 1c) A pass with time for two trees: each pass begins where the last one stopped, so every tree gets its turn.
      const sec = wtPolicy.maxRunSec;
      if (!sec) return fail('no-time-limit-in-policy', JSON.stringify(wtPolicy));
      rmSync(worktreeReclaimLedger(fx.stateRoot), { force: true });
      const removedInTurn = new Set<string>(); let judgedInTurn = 0;
      for (let pass = 0; pass < 8; pass++) {
        let reads = 0;
        if (pass === 3) reclaimWorktrees({ ...at, load1: () => limit }); // a busy turn in between does not lose the place
        const part = reclaimWorktrees({ ...at, load1: () => 0, clock: () => (reads++ > 2 ? sec * 1000 : 0), removeWorktree: (_repo, path) => { removedInTurn.add(path); return true; } });
        judgedInTurn += part.judged;
        if (part.judged > 2 || !part.next || !(part.kept['no time left in this pass']! > 0)) return fail('pass-ran-past-its-time', JSON.stringify(part));
      }
      if (removedInTurn.size !== 3) return fail('later-trees-never-had-a-turn', JSON.stringify({ judgedInTurn, removed: [...removedInTurn] }));
      rmSync(worktreeReclaimLedger(fx.stateRoot), { force: true });
      reclaimWorktrees({ ...at, load1: () => 0, cwds: () => null }); // the row the count below expects

      // 2) Over-threshold world row offers worktree-reclaim hq
      const hotWorld = worldRows(calmWorld(nowMs, wtPolicy.countMax + 25), policy);
      if (!hotWorld.choices.some(c => c.action === 'worktree-reclaim' && c.target === 'hq')) {
        return fail('world-rows-did-not-offer-reclaim', JSON.stringify(hotWorld.choices));
      }

      // 3) Maintenance tick in dry mode does not delete directories
      let dryRun!: ReclaimRun;
      const dryTick = runMaintenanceTick({
        policy: () => DEFAULT_MAINTENANCE_POLICY,
        hosts: () => [{ host: 'hq', state: { phase: 'draining', defers: 0, windowStart: new Date(nowMs).toISOString(), windowEnd: new Date(nowMs + 7_200_000).toISOString() }, inFlight: 0, onlyGateLease: false, healthy: true }],
        save: () => { /* noop */ },
        run: () => ({ ok: true, out: '0' }),
        reclaimWorktrees: (_host, apply) => {
          dryRun = reclaimWorktrees({
            repoGit: fx.repoGit, originMain: wtPolicy.originMain, stateRoot: fx.stateRoot, policy: wtPolicy,
            apply, nowMs, mergedHeads, cwds: () => [`${fx.liveProc}/subdir`],
          });
          return `would-remove=${dryRun.removed.length}`;
        },
        digest: () => { /* noop */ },
      }, new Date(nowMs));
      if (dryRun.apply !== false || dryRun.removed.length !== 3 || !fx.reclaimable.every(p => existsSync(p))) {
        return fail('dry-run-mismatch', JSON.stringify({ dryRun, lines: dryTick.lines }));
      }

      // 4) Maintenance tick in apply mode removes only the 3 clean+merged+idle+old trees via git worktree remove
      let applyRun!: ReclaimRun;
      const applyTick = runMaintenanceTick({
        policy: () => ({ ...DEFAULT_MAINTENANCE_POLICY, apply: true }),
        hosts: () => [{ host: 'hq', state: { phase: 'draining', defers: 0, windowStart: new Date(nowMs).toISOString(), windowEnd: new Date(nowMs + 7_200_000).toISOString() }, inFlight: 0, onlyGateLease: false, healthy: true }],
        save: () => { /* noop */ },
        run: () => ({ ok: true, out: '0' }),
        reclaimWorktrees: (_host, apply) => {
          applyRun = reclaimWorktrees({
            repoGit: fx.repoGit, originMain: wtPolicy.originMain, stateRoot: fx.stateRoot, policy: wtPolicy,
            apply, nowMs, mergedHeads, cwds: () => [`${fx.liveProc}/subdir`],
          });
          return `removed=${applyRun.removed.length}`;
        },
        digest: () => { /* noop */ },
      }, new Date(nowMs + 1000));

      const stillMissing = fx.reclaimable.filter(p => existsSync(p));
      const lostPreserved = fx.preserved.filter(p => !existsSync(p));
      if (applyRun.apply !== true || applyRun.removed.length !== 3 || stillMissing.length > 0 || lostPreserved.length > 0) {
        return fail('apply-reclaim-mismatch', JSON.stringify({ applyRun, stillMissing, lostPreserved }));
      }

      // 5) Check every kept reason recorded accurately and branches remain in repo.git
      const expectedKept = {
        'seat root': 1,
        'locked': 1,
        'a process works in it': 1,
        'tracked changes': 2,
        'ignored files to look at': 1,
        'HEAD not in origin/main': 1,
        [`younger than ${wtPolicy.minAgeH}h`]: 1,
      };
      for (const [k, n] of Object.entries(expectedKept)) {
        if (applyRun.kept[k] !== n) {
          return fail('kept-reason-count-mismatch', JSON.stringify({ expectedKept, actual: applyRun.kept }));
        }
      }
      const branches = runGit(fx.repoGit, ['branch', '--list']);
      for (const b of fx.branchesOfReclaimable) {
        if (!branches.includes(b)) {
          return fail('branch-lost-after-worktree-remove', JSON.stringify({ missing: b, branches }));
        }
      }

      // 6) Verify git worktree list --porcelain before/after, world rows heal under count_max, and JSONL ledger wrote 3 rows
      const porcelainAfter = runGit(fx.repoGit, ['worktree', 'list', '--porcelain']);
      if (fx.reclaimable.some(p => porcelainAfter.includes(p)) || !fx.preserved.every(p => porcelainAfter.includes(basenameCheck(p)))) {
        return fail('porcelain-list-mismatch', porcelainAfter);
      }
      const remainingTrees = listWorktrees(fx.repoGit).length;
      const healedWorld = worldRows(calmWorld(nowMs + 2000, remainingTrees), policy);
      if (healedWorld.demand !== 0 || remainingTrees > wtPolicy.countMax) {
        return fail('world-not-healed', JSON.stringify({ remainingTrees, countMax: wtPolicy.countMax, healedWorld }));
      }
      const ledgerLines = readFileSync(worktreeReclaimLedger(fx.stateRoot), 'utf8').trim().split('\n').map(l => JSON.parse(l) as ReclaimRun);
      if (ledgerLines.length !== 3) {
        return fail('ledger-row-count-mismatch', JSON.stringify({ len: ledgerLines.length }));
      }

      // 7) Edge/failure paths required by DEV-REVIEW:
      //    (a) empty target list (bare repo with 0 extra worktrees) -> tick completes cleanly with 0 removals
      const emptyBare = join(simDir, 'empty-repo.git');
      runGit(simDir, ['init', '--bare', emptyBare]);
      const emptyRun = reclaimWorktrees({
        repoGit: emptyBare, originMain: wtPolicy.originMain, stateRoot: fx.stateRoot, policy: wtPolicy,
        apply: true, nowMs, cwds: () => [],
      });
      if (emptyRun.total !== 0 || emptyRun.removed.length !== 0) {
        return fail('empty-target-list-mismatch', JSON.stringify(emptyRun));
      }

      //    (b) remove write failure + concurrent dirty/live transition + mid-tick restart across two extra worktrees
      const failWt = join(simDir, 'hands', 'wt', `fail-remove-${ctx.seed}`);
      const raceDirtyWt = join(simDir, 'hands', 'wt', `race-dirty-${ctx.seed}`);
      const raceLiveWt = join(simDir, 'hands', 'wt', `race-live-${ctx.seed}`);
      const restartWt = join(simDir, 'hands', 'wt', `restart-ok-${ctx.seed}`);
      const mainHead = runGit(fx.repoGit, ['rev-parse', policy.worktrees.originMain]);
      const raceFixtures = [
        ['fail', failWt, 32],
        ['dirty', raceDirtyWt, 30],
        ['live', raceLiveWt, 28],
        ['restart', restartWt, 26],
      ] as const;
      for (const [name, p, ageH] of raceFixtures) {
        runGit(fx.repoGit, ['worktree', 'add', '-b', `wt-${name}-${ctx.seed}`, p, mainHead]);
        backdateTree(p, nowMs - ageH * MS_PER_HOUR);
      }

      // Concurrent mutation during reclaim: failWt write-fails; raceDirtyWt gains untracked file & raceLiveWt gains cwd
      let cwdsCall = 0;
      const raceRun = reclaimWorktrees({
        repoGit: fx.repoGit,
        originMain: wtPolicy.originMain,
        stateRoot: fx.stateRoot,
        policy: { ...wtPolicy, maxPerRun: 1 }, // mid-tick stop after 1 successful remove (simulates restart bound)
        apply: true,
        nowMs,
        cwds: () => {
          cwdsCall++;
          if (cwdsCall === 1) return [`${fx.liveProc}/subdir`];
          // concurrent edit/cwd injection before remove checks run on younger trees
          if (!existsSync(join(raceDirtyWt, 'concurrent-edit.txt'))) {
            writeFileSync(join(raceDirtyWt, 'concurrent-edit.txt'), 'dirty during scan\n');
          }
          return [`${fx.liveProc}/subdir`, raceLiveWt];
        },
        removeWorktree: (rg, wp) => {
          if (wp.endsWith(`fail-remove-${ctx.seed}`)) return false; // injected write failure
          const r = spawnSync('git', ['-C', rg, 'worktree', 'remove', wp], { encoding: 'utf8' });
          return r.status === 0;
        },
      });
      // restartWt is removed (1 hit maxPerRun); failWt refused; raceDirtyWt & raceLiveWt stayed on disk
      if (!(raceRun.kept['remove refused'] === 1)
        || !(raceRun.kept['tracked changes'] >= 1)
        || !(raceRun.kept['a process works in it'] >= 1)
        || !existsSync(failWt) || !existsSync(raceDirtyWt) || !existsSync(raceLiveWt) || existsSync(restartWt)) {
        return fail('failure-and-concurrency-paths-mismatch', JSON.stringify({ raceRun, porcelain: runGit(fx.repoGit, ['worktree', 'list', '--porcelain']) }));
      }
      // Next tick after simulated restart still succeeds cleanly (raceLiveWt now idle, failWt writable, raceDirtyWt stays dirty)
      const postRestart = reclaimWorktrees({
        repoGit: fx.repoGit,
        originMain: wtPolicy.originMain,
        stateRoot: fx.stateRoot,
        policy: wtPolicy,
        apply: true,
        nowMs: nowMs + 60_000,
        cwds: () => [`${fx.liveProc}/subdir`],
      });
      if (postRestart.removed.length !== 2 || existsSync(failWt) || existsSync(raceLiveWt) || !existsSync(raceDirtyWt)) {
        return fail('post-restart-tick-mismatch', JSON.stringify(postRestart));
      }

      ctx.recorder.event('worktree-reap', {
        seed: ctx.seed,
        engine: ctx.engine,
        removed: applyRun.removed.length,
        remainingTrees,
        kept: applyRun.kept,
        maintLine: applyTick.lines[0] ?? '',
        postRestartRemoved: postRestart.removed.length,
      });
      return { ok: true };
    } finally {
      rmSync(simDir, { recursive: true, force: true });
    }
  },
}];

function basenameCheck(p: string): string {
  return p.split('/').pop() ?? p;
}
