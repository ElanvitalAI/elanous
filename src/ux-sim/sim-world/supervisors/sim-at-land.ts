// SIM-WORLD supervisors · SIM-AT-LAND-NOT-RAIL (대표 11-29 23:3x).
// Exercises the shipped policy (graphs/policies/sim-at-land.yaml), the landing gate (scripts/land-global-checks.ts landSimGate),
// and the daily main-red attribution kit (src/kit/sim-at-land/index.ts):
//   1. Non-supervisor/non-graph/non-sim PRs skip simulation completely (0 runs · no duplicate run).
//   2. Supervisor/graph/sim-registry PRs reuse existing same-head seed 1..5 legacy+graph receipts and log verbatim receipt output.
//   3. Missing or wrong-head receipts fail closed with the exact `eln --test sim world run` command.
//   4. Daily main-sweep red scenes attribute to the last modifying PR author with `railHold: false` (0 rail holds).
import { landSimGate } from '../../../../scripts/land-global-checks.js';
import {
  attributeMainRedScenes,
  loadSimAtLandPolicy,
  type SceneCommitInfo,
} from '../../../kit/sim-at-land/index.js';
import type {
  SimWorldEngine,
  SimWorldPack,
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
  SimWorldSummary,
  SimWorldVerdict,
} from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const emptyCounts = (): Record<SimWorldVerdict, number> => ({
  pass: 0, xfail: 0, promoted: 0, 'promote-required': 0, regression: 0,
  'ratchet-violation': 0, 'infra-error': 0, unlisted: 0, 'wrong-reason-red': 0,
  unmeasured: 0, malformed: 0, 'contract-violation': 0,
});

function makeSummary(input: {
  runId: string;
  seed: number;
  head: string;
  world: 'supervisors';
  scenario: string;
  engines: readonly SimWorldEngine[];
  verdict: SimWorldVerdict;
}): SimWorldSummary {
  const counts = emptyCounts();
  counts[input.verdict] = input.engines.length;
  return {
    schema: 'sim-world.summary/1',
    runId: input.runId,
    seed: input.seed,
    engine: 'both',
    only: input.scenario,
    worlds: [input.world],
    mainSha: input.head,
    sourceHead: input.head,
    expectBase: null,
    counts,
    scenarios: input.engines.map((engine) => ({
      world: input.world,
      scenario: input.scenario,
      engine,
      seed: input.seed,
      expected: 'green',
      actual: input.verdict === 'pass' ? 'pass' : 'fail',
      verdict: input.verdict,
      diffFirstLine: input.verdict === 'pass' ? null : 'injected main regression',
      observedReason: input.verdict === 'pass' ? null : 'injected-main-red',
      dir: `/sim/${input.runId}/${input.scenario}@${engine}`,
      wallMs: 12,
    })),
    worldWallMs: { [input.world]: 24 },
    replay: null,
    events: [],
    ok: input.verdict === 'pass',
  };
}

async function simAtLandNotRail(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadSimAtLandPolicy();
  if (policy.error) return fail('policy-load', policy.error);
  if (policy.dailyHoldRail !== false || policy.noDuplicateRun !== true) return fail('policy-flags', policy);
  if (policy.seeds.join(',') !== '1,2,3,4,5' || policy.engines.join(',') !== 'legacy,graph') {
    return fail('policy-matrix', { seeds: policy.seeds, engines: policy.engines });
  }

  const pr = 41000 + Math.floor(ctx.random() * 900);
  const headHex = Array.from({ length: 40 }, () => Math.floor(ctx.random() * 16).toString(16)).join('');
  const staleHeadHex = (headHex[0] === 'a' ? 'b' : 'a') + headHex.slice(1);
  const head12 = headHex.slice(0, 12);
  const basePack: SimWorldPack = {
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id: 'EXISTING-SCENE', module: 'src/ux-sim/sim-world/supervisors/existing.ts' }],
  };
  const headPack: SimWorldPack = {
    schema: 1,
    world: 'supervisors',
    scenarios: [
      { id: 'EXISTING-SCENE', module: 'src/ux-sim/sim-world/supervisors/existing.ts' },
      { id: 'SUP-SIM-AT-LAND-NOT-RAIL', module: 'src/ux-sim/sim-world/supervisors/sim-at-land.ts' },
    ],
  };

  // 1. Non-trigger PR (docs/UI only) -> skipped completely, 0 simulation runs.
  const skipLogs: string[] = [];
  const skipErrors: string[] = [];
  const skipOk = landSimGate({
    changedFiles: ['docs/guide.md', 'src/ui/note.ts'],
    cwd: ctx.universeRoot,
    log: (m) => skipLogs.push(m),
    error: (m) => skipErrors.push(m),
    simContext: { pr, base: staleHeadHex, head: headHex, policy, basePacks: [basePack], headPacks: [headPack], summaries: [] },
  });
  const skipLine = skipLogs.join('\n');
  if (!skipOk || skipErrors.length !== 0 || !skipLine.includes(`[sim-at-land] skip pr=#${pr} head=${head12} reason=no-supervisor-graph-sim-changes`)) {
    return fail('non-trigger-skip', { skipOk, skipLogs, skipErrors });
  }

  // 2. Supervisor/sim PR with complete same-head seed 1..5 legacy+graph receipts -> reuses existing receipts, logs verbatim receipt line.
  const validSummaries = policy.seeds.map((seed) => makeSummary({
    runId: `${pr}-${head12}-s${seed}-SUP-SIM-AT-LAND-NOT-RAIL`,
    seed,
    head: headHex,
    world: 'supervisors',
    scenario: 'SUP-SIM-AT-LAND-NOT-RAIL',
    engines: policy.engines,
    verdict: 'pass',
  }));
  const passLogs: string[] = [];
  const passErrors: string[] = [];
  const passOk = landSimGate({
    changedFiles: ['src/ux-sim/sim-world/supervisors/sim-at-land.ts', 'src/ux-sim/worlds/sim-world-supervisors.yaml'],
    cwd: ctx.universeRoot,
    log: (m) => passLogs.push(m),
    error: (m) => passErrors.push(m),
    simContext: { pr, base: staleHeadHex, head: headHex, policy, basePacks: [basePack], headPacks: [headPack], summaries: validSummaries },
  });
  const passLine = passLogs.join('\n');
  if (!passOk || passErrors.length !== 0 || !passLine.includes(`[sim-at-land] PASS pr=#${pr} head=${head12} reusedExisting=true scenes=[supervisors/SUP-SIM-AT-LAND-NOT-RAIL] receipts=10`)) {
    return fail('trigger-reuse-pass', { passOk, passLogs, passErrors });
  }

  // 3. Stale-head or missing receipt -> fail closed with exact missing entries and run command.
  const staleSummaries = validSummaries.map((s) => ({ ...s, sourceHead: staleHeadHex }));
  const failLogs: string[] = [];
  const failErrors: string[] = [];
  const failOk = landSimGate({
    changedFiles: ['src/ux-sim/sim-world/supervisors/sim-at-land.ts'],
    cwd: ctx.universeRoot,
    log: (m) => failLogs.push(m),
    error: (m) => failErrors.push(m),
    simContext: { pr, base: staleHeadHex, head: headHex, policy, basePacks: [basePack], headPacks: [headPack], summaries: staleSummaries },
  });
  const failLine = failErrors.join('\n');
  if (failOk || !failLine.includes(`[sim-at-land] FAIL pr=#${pr} head=${head12} missing=10`) || !failLine.includes('eln --test sim world run supervisors --seed 1 --engine both --only SUP-SIM-AT-LAND-NOT-RAIL')) {
    return fail('stale-head-fail-closed', { failOk, failLogs, failErrors });
  }

  // 4. Daily main-sweep red attribution -> attributes to last PR author, NEVER holds rail (railHold === false).
  const redSummary = makeSummary({
    runId: `main-${head12}-s1-SUP-SIM-AT-LAND-NOT-RAIL`,
    seed: 1,
    head: headHex,
    world: 'supervisors',
    scenario: 'SUP-SIM-AT-LAND-NOT-RAIL',
    engines: ['legacy', 'graph'],
    verdict: 'regression',
  });
  const report = attributeMainRedScenes({
    summaries: [redSummary],
    packs: [headPack],
    date: '2026-12-01',
    policy,
    resolveLastChange: (paths): SceneCommitInfo | null => (
      paths.includes('src/ux-sim/sim-world/supervisors/sim-at-land.ts')
        ? { sha: headHex, author: 'hand-agy-3', subject: `feat(sim-at-land): add landing gate (#${pr})` }
        : null
    ),
  });
  if (report.railHold !== false || report.incidents.length !== 1) return fail('daily-red-count', report);
  const inc = report.incidents[0]!;
  if (inc.pr !== pr || inc.author !== 'hand-agy-3' || inc.railHold !== false || inc.scenario !== 'SUP-SIM-AT-LAND-NOT-RAIL') {
    return fail('daily-red-row', inc);
  }

  ctx.recorder.event('sim-at-land-not-rail', {
    seed: ctx.seed,
    engine: ctx.engine,
    pr,
    skipLine,
    passLine,
    failHeadDetected: true,
    dailyIncidents: report.incidents.length,
    railHold: report.railHold,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SIM-AT-LAND-NOT-RAIL',
    title: 'sim runs once at landing (land-global-checks) for supervisor/graph/sim PRs only · reuses same-head seed 1..5 legacy+graph receipts · non-trigger PRs skip · daily main reds attribute to last PR author with railHold=false',
    run: simAtLandNotRail,
  },
];
