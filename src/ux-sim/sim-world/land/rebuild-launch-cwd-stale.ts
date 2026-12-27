import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { queuePrRebuild, rebuildRetryPolicy, refreshPrRebuildBase } from '../../../autopilot/runner.js';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { listHarnessQueue, tickHarnessQueue } from '../../../harness/harness-queue.js';
import { POLICY_PATH } from '../../../kit/smart-merge/repair-lane.js';
import { DEFAULT_RECENT_CHANGE_WINDOW_DAYS, decideAskPreflight, parseAskTargetPathHintsResult } from '../../../self-dev/launch-preflight.js';
import { tracedPathReferences } from '../../../self-implement/goal-author.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

function fixture(root: string, files: readonly string[]) {
  const upstream = join(root, 'upstream');
  const checkout = join(root, 'checkout');
  const raw = parse(readFileSync(POLICY_PATH, 'utf8'))?.repair_lane?.rebuild;
  const policy = { base: String(raw?.base), seat: String(raw?.seat), maxTargetPaths: rebuildRetryPolicy(raw).maxTargetPaths };
  mkdirSync(upstream, { recursive: true });
  const must = (cwd: string, ...args: string[]) => {
    const result = gitAt(cwd)(args);
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  must(upstream, 'init', '-b', policy.base);
  must(upstream, ...SMART_MERGE_IDENTITY, 'commit', '--allow-empty', '-m', 'old main');
  must(root, 'clone', upstream, checkout);
  const old = must(checkout, 'rev-parse', policy.base);
  mkdirSync(join(upstream, 'src'));
  for (const file of files) writeFileSync(join(upstream, file), 'export {};\n');
  must(upstream, 'add', '--', ...files);
  must(upstream, ...SMART_MERGE_IDENTITY, 'commit', '-m', 'targets on upstream main');
  const latest = must(upstream, 'rev-parse', 'HEAD');
  const target = { repo: 'fixture/rebuild', cwd: checkout };
  return {
    checkout, upstream, old, latest, must, policy,
    queue: () => queuePrRebuild({ number: 1, head: latest, files }, target, policy, root,
      { baseCommit: refreshPrRebuildBase(gitAt(checkout), policy.base) }),
  };
}

function preflight(root: string, cwd: string, paths: readonly string[]) {
  const goalFile = join(root, 'goal.md');
  writeFileSync(goalFile, ['## TRACED PATHS', ...paths.map(path => `- ${path}`)].join('\n'));
  return decideAskPreflight({
    goalFile, declaredPathsRoot: cwd, liveRunWindowMinutes: 0, recentChangeWindowDays: DEFAULT_RECENT_CHANGE_WINDOW_DAYS,
  }, {
    readGoalDocument: path => readFileSync(path, 'utf8'),
    tracedPaths: document => tracedPathReferences(document).map(({ path }) => path),
    listOpenPrs: () => [],
    listUnfinishedRuns: () => [],
    countRecentChanges: () => ({}),
    listPreexistingFailureTestFiles: () => ({ state: 'checked', files: [] }),
    queryRunningRuns: () => { throw new Error('fixture has no external run inventory'); },
  }, false);
}

async function launchScene(ctx: SimWorldScenarioContext, files: readonly string[]) {
  const root = ctx.universeRoot;
  const f = fixture(root, files);
  // The goal names at most as many paths as the policy lets it.
  const expectedTraced = Math.min(files.length, f.policy.maxTargetPaths);
  // Control: the same authored goal would be refused in the old checkout.
  const oldDecision = preflight(root, f.checkout, files);
  const queued = await f.queue();
  const configPath = join(root, 'queue-config.json');
  writeFileSync(configPath, '{}');
  let launches = 0;
  let traced = 0;
  let missing = -1;
  let exactCheckout = false;
  const tick = await tickHarnessQueue({
    root, configPath, prodFreezeRoot: root,
    processes: () => [], podRuns: () => new Set(), authorShadow: () => {},
    pool: () => ({ running: 0, pending: 0, reserved: 0, limit: 1 }),
    cap: () => 1, releaseGateActive: () => false, resourceHostLoad: () => null,
    launch: async row => {
      if (!row.launchCwd) throw new Error('queued launch has no cwd');
      const targets = parseAskTargetPathHintsResult(row.input).paths;
      exactCheckout = f.must(row.launchCwd, 'rev-parse', 'HEAD') === f.latest
        && targets.every(path => existsSync(join(row.launchCwd!, path)));
      const decision = preflight(root, row.launchCwd, targets);
      traced = decision.result.paths.length;
      missing = decision.result.missingDeclaredPathCount;
      if (!decision.shouldLaunch) throw new Error('authored rebuild goal was refused');
      launches++;
      return process.pid;
    },
  }, queued.id);
  const evidence = {
    oldMissing: oldDecision.result.missingDeclaredPathCount, oldLaunch: oldDecision.shouldLaunch,
    exactCheckout, traced, missing, launches, dispatch: tick.outcome,
    localMainMoved: f.must(f.checkout, 'rev-parse', f.policy.base) !== f.old,
  };
  ctx.recorder.event('rebuild.launch-cwd', evidence);
  const ok = evidence.oldMissing === files.length && !evidence.oldLaunch && exactCheckout
    && traced === expectedTraced && missing === 0 && launches === 1 && tick.outcome === 'launched' && !evidence.localMainMoved;
  return ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify(evidence) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REBUILD-LAUNCH-CWD-STALE',
    title: 'Rebuild dispatch uses a checkout from the freshly fetched base',
    run: ctx => launchScene(ctx, ['src/target.ts']),
  },
  {
    id: 'REBUILD-LAUNCH-CWD-STALE-EDGES',
    title: 'Pinned tree rejects absent targets and a failed fetch cannot enqueue a rebuild',
    async run(ctx) {
      const root = ctx.universeRoot;
      const tracked = 'target.ts';
      const nested = 'src/target.ts';
      const absent = 'src/absent.ts';
      const f = fixture(root, [tracked, nested]);
      await f.queue();
      const [row] = listHarnessQueue({ root });
      if (!row?.launchCwd) throw new Error('queued launch has no cwd');
      rmSync(join(row.launchCwd, tracked));
      writeFileSync(join(row.launchCwd, absent), 'untracked shadow');
      const present = preflight(root, row.launchCwd, [tracked, nested]);
      const missing = preflight(root, row.launchCwd, [absent]);
      f.must(f.checkout, 'remote', 'set-url', 'origin', join(root, 'missing-remote'));
      let failure = '';
      try { await f.queue(); }
      catch (error) { failure = String(error); }
      const evidence = {
        trackedLaunch: present.shouldLaunch, trackedMissing: present.result.missingDeclaredPathCount,
        trackedPaths: present.result.paths,
        absentLaunch: missing.shouldLaunch, absentMissing: missing.result.missingDeclaredPathCount,
        absentBlockers: missing.result.blockers.map(({ name }) => name), failure,
        queued: listHarnessQueue({ root }).length, localMainMoved: f.must(f.checkout, 'rev-parse', f.policy.base) !== f.old,
      };
      ctx.recorder.event('rebuild.launch-cwd-edges', evidence);
      const ok = evidence.trackedLaunch && evidence.trackedMissing === 0 && evidence.trackedPaths.includes('target.ts')
        && !evidence.absentLaunch && evidence.absentMissing === 1
        && evidence.absentBlockers.includes('실재하지 않는 traced path: src/absent.ts')
        && failure.includes(`origin/${f.policy.base} refresh failed`) && evidence.queued === 1 && !evidence.localMainMoved;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
    },
  },
  {
    id: 'REBUILD-LAUNCH-CWD-STALE-EVENT',
    title: 'A stale main and sixteen upstream paths yield the traced paths the policy allows and one fake launch',
    run: ctx => launchScene(ctx, Array.from({ length: 16 }, (_, index) => `src/target-${index}.ts`)),
  },
];
