// SUP-SMART-MERGE-V2: 5-seed supervisor scenario verifying SMART-MERGE-V2 across legacy and graph (real GitWorld) engines.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import {
  computeDeltaPatchId,
  gitAssembleBundleCandidate,
  runSmartMergeV2,
  type SmartMergeV2Delta,
  type SmartMergeV2Ports,
} from '../../../kit/smart-merge/v2.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function makeSimDiff(file: string, oldLine: string, newLine: string, startLine = 1): string {
  return [
    `diff --git a/${file} b/${file}`,
    'index 1111111..2222222 100644',
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${startLine},1 +${startLine},1 @@`,
    `-${oldLine}`,
    `+${newLine}`,
    '',
  ].join('\n');
}

function makeSimPorts(overrides?: Partial<SmartMergeV2Ports> & { initialMain?: string }): {
  ports: SmartMergeV2Ports;
  calls: {
    gates: string[];
    judgments: string[];
    landed: number[];
    closed: number[];
  };
  setMainHead: (head: string) => void;
} {
  let mainHead = overrides?.initialMain ?? 'sim-main-000';
  let bundleSeq = 5000;
  let headSeq = 0;
  const calls = {
    gates: [] as string[],
    judgments: [] as string[],
    landed: [] as number[],
    closed: [] as number[],
  };

  const ports: SmartMergeV2Ports = {
    now: () => new Date('2026-12-01T12:00:00Z'),
    currentMainHead: () => mainHead,
    reconcileRemoteState: () => ({ ok: true }),
    assembleCandidate: ({ baseMain, deltas }) => {
      headSeq += 1;
      return { ok: true, candidateHead: `sim-cand-${baseMain}-${deltas.map((d) => d.pr).join('-')}-${headSeq}` };
    },
    resolveConflict: ({ delta, kind }) => ({
      ok: true,
      newHead: `${delta.head}-resolved-${kind}`,
      resolvedPatchId: delta.patchId,
      reason: `sim-auto-${kind}`,
    }),
    rejudge: () => 'pass',
    restackCandidate: ({ toMain, prs }) => {
      headSeq += 1;
      return { ok: true, candidateHead: `sim-restacked-${toMain}-${prs.join('-')}-${headSeq}` };
    },
    gateCandidate: ({ candidateHead }) => {
      calls.gates.push(candidateHead);
      return 'pass';
    },
    judgeCandidate: ({ candidateHead }) => {
      calls.judgments.push(candidateHead);
      return 'pass';
    },
    writeBundlePr: () => {
      bundleSeq += 1;
      return { ok: true, bundlePr: bundleSeq };
    },
    landPr: ({ pr }) => {
      calls.landed.push(pr);
      mainHead = `sim-main-after-${pr}-${calls.landed.length}`;
      return { ok: true, newMainHead: mainHead };
    },
    closeOriginalPr: (pr) => {
      calls.closed.push(pr);
      return true;
    },
    ...overrides,
  };

  return {
    ports,
    calls,
    setMainHead: (head) => {
      mainHead = head;
    },
  };
}

interface SeedRow {
  readonly seed: number;
  readonly bundled: number;
  readonly closed: number;
  readonly restacks: number;
  readonly parkedOnFault: number;
  readonly writeFailClosed: number;
  readonly restartCarried: number;
  readonly structuralCells: number;
  readonly autoResolveRate: number;
  readonly carryRate: number;
}

function runSeed(seed: number, engine: 'legacy' | 'graph', rootDir: string): SeedRow {
  const basePr = seed * 1000;
  const seedDir = join(rootDir, `seed-${seed}-${engine}`);
  const mainLedger = join(seedDir, 'ledger.json');
  const f2Ledger = join(seedDir, 'f2-ledger.json');
  const f3Ledger = join(seedDir, 'f3-ledger.json');
  const f4Ledger = join(seedDir, 'f4-ledger.json');

  // Step 1: Golden path (+ real GitWorld assembly/restack/land in graph engine)
  let bundled = 0;
  let closed = 0;
  let restacks = 0;
  let structuralCells = 0;
  let autoResolveRate = 0;

  const lockFile = 'bun.lock';
  const genFile = `src/generated/s${seed}.ts`;
  const appFile = `docs/changelog/s${seed}.md`;
  const semFile = `src/kit/worker/s${seed}.ts`;

  let carryDiff1 = makeSimDiff(genFile, 'v0', `v${seed}-gen`, 1);
  let carryDiff2 = makeSimDiff(semFile, 'v0', `v${seed}-sem`, 1);

  if (engine === 'graph') {
    const world = new GitWorld();
    try {
      // Use real generated/lockfile/append/semantic paths so all 4 conflict recipes exercise real metrics.autoResolveRate.
      const f1Path = `src/generated/s${seed}.ts`;
      const f2Path = 'bun.lock';
      const f3Path = `docs/changelog/s${seed}.md`;
      const f4Path = `src/kit/worker/s${seed}.ts`;
      const c1 = world.onBranch(`pr-${basePr + 1}`, { [f1Path]: `export const a = ${seed};\n` }, `pr ${basePr + 1}`, 'origin/main');
      const c2 = world.onBranch(`pr-${basePr + 2}`, { [f2Path]: `lock-v${seed}\n` }, `pr ${basePr + 2}`, 'origin/main');
      const c3 = world.onBranch(`pr-${basePr + 3}`, { [f3Path]: `- seed ${seed}\n` }, `pr ${basePr + 3}`, 'origin/main');
      const c4 = world.onBranch(`pr-${basePr + 4}`, { [f4Path]: `export const d = ${seed};\n` }, `pr ${basePr + 4}`, 'origin/main');

      const d1 = world.authorRun(['show', '--format=', c1]).stdout;
      const d2 = world.authorRun(['show', '--format=', c2]).stdout;
      const d3 = world.authorRun(['show', '--format=', c3]).stdout;
      const d4 = world.authorRun(['show', '--format=', c4]).stdout;
      carryDiff1 = d1;
      carryDiff2 = d4;

      const base0 = world.remoteHead('main');
      const concurrentMain = world.onMain(
        {
          [`src/sim/concurrent-${seed}.ts`]: `export const concurrent = ${seed};\n`,
          [f2Path]: `lock-main-${seed}\n`,
        },
        `concurrent move + lockfile clash ${seed}`,
      );
      world.landRun(['fetch', 'origin']);
      let mainSeen = base0;
      let gatePasses = 0;

      const secDiff = makeSimDiff(`src/auth/sec-${seed}.ts`, 'deny', 'allow', 1);
      const hotDiff1 = makeSimDiff('src/runtime/coordinator.ts', 'h0', `h${seed}-1`, 1);
      const hotDiff2 = makeSimDiff('src/runtime/coordinator.ts', 'h0', `h${seed}-2`, 30);

      const graphPorts: SmartMergeV2Ports = {
        git: world.landRun,
        currentMainHead: () => mainSeen,
        reconcileRemoteState: () => ({ ok: true }),
        assembleCandidate: ({ branch, baseMain, deltas, trailers }) => {
          if (deltas.every((d) => d.pr === basePr + 1 || d.pr === basePr + 2 || d.pr === basePr + 3 || d.pr === basePr + 4)) {
            return gitAssembleBundleCandidate(world.landRun, { branch, baseMain, deltas, trailers });
          }
          return { ok: true, candidateHead: `sim-solo-${baseMain}-${deltas.map((d) => d.pr).join('-')}` };
        },
        // When lockfile PR c2 clashes with main, create a real resolved Git commit on origin/`pr-${delta.pr}-resolved`!
        resolveConflict: ({ delta, kind }) => {
          if (kind === 'lockfile' && delta.pr === basePr + 2) {
            const resolvedHead = world.onBranch(
              `pr-${delta.pr}-resolved`,
              { [f2Path]: `lock-main-${seed}\nlock-v${seed}\n` },
              `resolve lockfile PR #${delta.pr}`,
              'origin/main',
            );
            world.landRun(['fetch', 'origin']);
            const resolvedDiffText = world.authorRun(['show', '--format=', resolvedHead]).stdout;
            return { ok: true, newHead: resolvedHead, resolvedDiffText, reason: 'auto-lockfile-union' };
          }
          return { ok: true, newHead: delta.head, reason: `auto-${kind}` };
        },
        rejudge: () => 'pass',
        restackCandidate: ({ branch, toMain, deltas, trailers }) => {
          world.landRun(['fetch', 'origin']);
          return gitAssembleBundleCandidate(world.landRun, { branch, baseMain: toMain, deltas, trailers });
        },
        gateCandidate: ({ lane }) => {
          if (lane === 'bundle') {
            gatePasses += 1;
            if (gatePasses === 1) {
              // Advance main concurrently mid-gate so verifyCandidateCurrent restacks & re-verifies!
              mainSeen = concurrentMain;
            }
          }
          return 'pass';
        },
        judgeCandidate: () => 'pass',
        writeBundlePr: () => ({ ok: true, bundlePr: 8000 + seed }),
        landPr: ({ lane, candidateHead }) => {
          if (lane === 'bundle') {
            world.landRun(['checkout', '-B', 'land-main', 'origin/main']);
            world.landRun(['merge', '--ff-only', candidateHead]);
            world.landRun(['push', 'origin', 'land-main:main']);
            const head = world.remoteHead('main');
            mainSeen = head;
            return { ok: true, newMainHead: head };
          }
          mainSeen = `${mainSeen}-solo`;
          return { ok: true, newMainHead: mainSeen };
        },
        closeOriginalPr: () => true,
      };

      const res1 = runSmartMergeV2(
        [
          { pr: basePr + 1, head: c1, cell: `CELL-${basePr + 1}`, files: [f1Path], diffText: d1, judged: 'pass', receiptId: `r-${basePr + 1}`, conflictFiles: [f1Path] },
          { pr: basePr + 2, head: c2, cell: `CELL-${basePr + 2}`, files: [f2Path], diffText: d2, judged: 'pass', receiptId: `r-${basePr + 2}`, conflictFiles: [f2Path] },
          { pr: basePr + 3, head: c3, cell: `CELL-${basePr + 3}`, files: [f3Path], diffText: d3, judged: 'pass', receiptId: `r-${basePr + 3}`, conflictFiles: [f3Path] },
          { pr: basePr + 4, head: c4, cell: `CELL-${basePr + 4}`, files: [f4Path], diffText: d4, judged: 'pass', receiptId: `r-${basePr + 4}`, conflictFiles: [f4Path] },
          { pr: basePr + 5, head: `h-${basePr + 5}`, cell: `CELL-${basePr + 5}`, files: [`src/auth/sec-${seed}.ts`], diffText: secDiff, judged: 'pass', receiptId: `r-${basePr + 5}` },
          { pr: basePr + 6, head: `h-${basePr + 6}`, cell: `CELL-${basePr + 6}`, files: ['src/runtime/coordinator.ts'], diffText: hotDiff1, judged: 'pass', receiptId: `r-${basePr + 6}` },
          { pr: basePr + 7, head: `h-${basePr + 7}`, cell: `CELL-${basePr + 7}`, files: ['src/runtime/coordinator.ts'], diffText: hotDiff2, judged: 'pass', receiptId: `r-${basePr + 7}` },
        ],
        graphPorts,
        { statePath: mainLedger },
      );

      if (res1.metrics.gatesRun < 2 || res1.metrics.judgmentsRun < 2) {
        throw new Error(`graph seed ${seed}: expected re-gate/re-judge after post-gate restack`);
      }
      if (!world.show('main', f1Path).includes(`export const a = ${seed};`) || !world.show('main', f4Path).includes(`export const d = ${seed};`)) {
        throw new Error(`graph seed ${seed}: landed bundle files missing from origin/main`);
      }
      if (!world.show('main', `src/sim/concurrent-${seed}.ts`).includes(`concurrent = ${seed}`)) {
        throw new Error(`graph seed ${seed}: concurrent main move commit lost on restack`);
      }
      const lockContent = world.show('main', f2Path);
      if (!lockContent.includes(`lock-main-${seed}`) || !lockContent.includes(`lock-v${seed}`)) {
        throw new Error(`graph seed ${seed}: real git lockfile conflict resolution missing on origin/main`);
      }

      bundled = res1.bundles[0]!.sourcePrs.length;
      closed = res1.bundles[0]!.closedSourcePrs.length;
      restacks = res1.metrics.restacks;
      structuralCells = res1.structuralRepairCells.length;
      // Record ACTUAL computed conflict resolution rate from runSmartMergeV2 metrics (never hardcoded).
      autoResolveRate = res1.metrics.autoResolveRate;
    } finally {
      world.dispose();
    }
  } else {
    const lockDiff = makeSimDiff(lockFile, '1.0.0', `1.0.${seed}`, 1);
    const appDiff = makeSimDiff(appFile, '- prev', `- seed ${seed}`, 1);
    const secDiff = makeSimDiff(`src/auth/sec-${seed}.ts`, 'deny', 'allow', 1);
    const hotDiff1 = makeSimDiff('src/runtime/coordinator.ts', 'h0', `h${seed}-1`, 1);
    const hotDiff2 = makeSimDiff('src/runtime/coordinator.ts', 'h0', `h${seed}-2`, 30);

    let mainPolls = 0;
    const { ports: p1, setMainHead: setM1 } = makeSimPorts({
      initialMain: `sim-main-${seed}-0`,
      currentMainHead: () => {
        mainPolls += 1;
        if (mainPolls === 2) {
          setM1(`sim-main-${seed}-moved`);
          return `sim-main-${seed}-moved`;
        }
        return mainPolls >= 2 ? `sim-main-${seed}-moved` : `sim-main-${seed}-0`;
      },
    });

    const res1 = runSmartMergeV2(
      [
        { pr: basePr + 1, head: `h-${basePr + 1}`, cell: `CELL-${basePr + 1}`, files: [genFile], diffText: carryDiff1, judged: 'pass', receiptId: `r-${basePr + 1}`, conflictFiles: [genFile] },
        { pr: basePr + 2, head: `h-${basePr + 2}`, cell: `CELL-${basePr + 2}`, files: [lockFile], diffText: lockDiff, judged: 'pass', receiptId: `r-${basePr + 2}`, conflictFiles: [lockFile] },
        { pr: basePr + 3, head: `h-${basePr + 3}`, cell: `CELL-${basePr + 3}`, files: [appFile], diffText: appDiff, judged: 'pass', receiptId: `r-${basePr + 3}`, conflictFiles: [appFile] },
        { pr: basePr + 4, head: `h-${basePr + 4}`, cell: `CELL-${basePr + 4}`, files: [semFile], diffText: carryDiff2, judged: 'pass', receiptId: `r-${basePr + 4}`, conflictFiles: [semFile] },
        { pr: basePr + 5, head: `h-${basePr + 5}`, cell: `CELL-${basePr + 5}`, files: [`src/auth/sec-${seed}.ts`], diffText: secDiff, judged: 'pass', receiptId: `r-${basePr + 5}` },
        { pr: basePr + 6, head: `h-${basePr + 6}`, cell: `CELL-${basePr + 6}`, files: ['src/runtime/coordinator.ts'], diffText: hotDiff1, judged: 'pass', receiptId: `r-${basePr + 6}` },
        { pr: basePr + 7, head: `h-${basePr + 7}`, cell: `CELL-${basePr + 7}`, files: ['src/runtime/coordinator.ts'], diffText: hotDiff2, judged: 'pass', receiptId: `r-${basePr + 7}` },
      ],
      p1,
      { statePath: mainLedger },
    );

    bundled = res1.bundles[0]!.sourcePrs.length;
    closed = res1.bundles[0]!.closedSourcePrs.length;
    restacks = res1.metrics.restacks;
    structuralCells = res1.structuralRepairCells.length;
    autoResolveRate = res1.metrics.autoResolveRate;
  }

  // Step 2 (F2): conflict resolution failure parks failed delta while healthy sibling still bundles & closes
  const { ports: p2 } = makeSimPorts({
    resolveConflict: ({ delta }) =>
      delta.pr === basePr + 20
        ? { ok: false, reason: 'semantic conflict needs author rework' }
        : { ok: true, newHead: `${delta.head}-ok`, reason: 'ok' },
  });
  const resF2 = runSmartMergeV2(
    [
      { pr: basePr + 20, head: `h-${basePr + 20}`, files: [`src/f2-fail-${seed}.ts`], diffText: makeSimDiff(`src/f2-fail-${seed}.ts`, 'a', 'b'), judged: 'pass', conflictFiles: [`src/f2-fail-${seed}.ts`] },
      { pr: basePr + 21, head: `h-${basePr + 21}`, files: [`src/f2-ok-${seed}.ts`], diffText: makeSimDiff(`src/f2-ok-${seed}.ts`, 'c', 'd'), judged: 'pass', receiptId: `r-${basePr + 21}` },
    ],
    p2,
    { statePath: f2Ledger },
  );
  if (!resF2.closedSourcePrs.includes(basePr + 21)) {
    throw new Error(`seed ${seed}: F2 healthy sibling PR #${basePr + 21} was not bundled/closed`);
  }
  if (!resF2.parkedPrs.includes(basePr + 20) || resF2.metrics.autoResolveRate !== 0) {
    throw new Error(`seed ${seed}: F2 forced resolution failure must report autoResolveRate=0 and park #${basePr + 20}`);
  }

  // Step 3 (F3): PR write failure -> original PRs stay OPEN (0 closed)
  const { ports: p3 } = makeSimPorts({
    writeBundlePr: () => ({ ok: false, error: 'simulated bundle PR creation 502' }),
  });
  const resF3 = runSmartMergeV2(
    [{ pr: basePr + 30, head: `h-${basePr + 30}`, files: [`src/f3-${seed}.ts`], diffText: makeSimDiff(`src/f3-${seed}.ts`, 'x', 'y'), judged: 'pass', receiptId: `r-${basePr + 30}` }],
    p3,
    { statePath: f3Ledger },
  );
  if (resF3.closedSourcePrs.length !== 0 || resF3.bundles[0]?.written !== false) {
    throw new Error(`seed ${seed}: F3 PR write failure must remain fail-closed with 0 closed PRs`);
  }

  // Step 4 (F4): seed 2 carry receipts first, then simulate close failure -> restart reconciles state,
  // retries unclosed PR without duplicate land, and carries 2 persisted pass receipts by patch-id onto pending PRs
  const f4CrashDiff = makeSimDiff(`src/f4-crash-${seed}.ts`, 'before', 'after', 1);
  const { ports: p4Seed } = makeSimPorts();
  runSmartMergeV2(
    [
      { pr: basePr + 41, head: `h-${basePr + 41}`, files: [genFile], diffText: carryDiff1, judged: 'pass', receiptId: `r-carry-${seed}-1` },
      { pr: basePr + 42, head: `h-${basePr + 42}`, files: [semFile], diffText: carryDiff2, judged: 'pass', receiptId: `r-carry-${seed}-2` },
    ],
    p4Seed,
    { statePath: f4Ledger },
  );

  let f4RestartBundleSeq = 6000;
  const { ports: p4Crash } = makeSimPorts({
    closeOriginalPr: (pr) => {
      if (pr === basePr + 40) return false;
      return true;
    },
  });
  const res4Crash = runSmartMergeV2(
    [{ pr: basePr + 40, head: `h-${basePr + 40}`, files: [`src/f4-crash-${seed}.ts`], diffText: f4CrashDiff, judged: 'pass', receiptId: `r-${basePr + 40}` }],
    p4Crash,
    { statePath: f4Ledger },
  );
  const crashBundlePr = res4Crash.bundles[0]!.bundlePr;

  const f4LandedOnRestart: number[] = [];
  const f4ClosedOnRestart: number[] = [];
  const { ports: p4Restart } = makeSimPorts({
    reconcileRemoteState: ({ bundles }) => ({
      ok: true,
      landedBundles: bundles.filter((b) => b.landed).map((b) => b.bundlePr),
    }),
    writeBundlePr: () => {
      f4RestartBundleSeq += 1;
      return { ok: true, bundlePr: f4RestartBundleSeq };
    },
    landPr: ({ pr }) => {
      f4LandedOnRestart.push(pr);
      return { ok: true, newMainHead: `sim-f4-landed-${pr}` };
    },
    closeOriginalPr: (pr) => {
      f4ClosedOnRestart.push(pr);
      return true;
    },
  });
  const resF4 = runSmartMergeV2(
    [
      // Already landed -> skipped with 0 duplicate lands, and basePr+40 closed via startup retry!
      { pr: basePr + 40, head: `h-${basePr + 40}`, files: [`src/f4-crash-${seed}.ts`], diffText: f4CrashDiff, judged: 'pass', receiptId: `r-${basePr + 40}` },
      // Two pending deltas with same patch-ids -> carried!
      { pr: basePr + 50, head: `h-${basePr + 50}`, files: [genFile], patchId: computeDeltaPatchId(carryDiff1), judged: 'pending' },
      { pr: basePr + 51, head: `h-${basePr + 51}`, files: [semFile], patchId: computeDeltaPatchId(carryDiff2), judged: 'pending' },
    ],
    p4Restart,
    { statePath: f4Ledger },
  );

  if (!f4ClosedOnRestart.includes(basePr + 40)) {
    throw new Error(`seed ${seed}: F4 restart did not retry closing unclosed PR #${basePr + 40}`);
  }
  if (f4LandedOnRestart.includes(crashBundlePr) || f4LandedOnRestart.includes(basePr + 40)) {
    throw new Error(`seed ${seed}: F4 restart duplicated landing for already-landed bundle #${crashBundlePr} / PR #${basePr + 40}`);
  }
  if (
    !resF4.carriedPrs.includes(basePr + 50) ||
    !resF4.carriedPrs.includes(basePr + 51) ||
    resF4.carriedPrs.length !== 2 ||
    resF4.metrics.carryRate !== 1
  ) {
    throw new Error(`seed ${seed}: F4 restart did not carry both pending PR receipts (got ${JSON.stringify(resF4.carriedPrs)}, carryRate=${resF4.metrics.carryRate})`);
  }
  if (!resF4.closedSourcePrs.includes(basePr + 50) || !resF4.closedSourcePrs.includes(basePr + 51)) {
    throw new Error(`seed ${seed}: F4 carried pending PRs #${basePr + 50}/#${basePr + 51} were not bundled & closed`);
  }

  // Step 4b (F4 pre-persist remote bundle reconciliation): remote PR created before local persist -> reused on restart with 0 duplicate writeBundlePr
  let prePersistWrites = 0;
  let prePersistUpdated: number | null = null;
  const f4PreLedger = join(seedDir, 'f4-prepersist-ledger.json');
  const { ports: p4Pre } = makeSimPorts({
    reconcileRemoteState: () => ({
      ok: true,
      openBundles: [
        {
          bundlePr: 5999,
          candidateBranch: `smart-merge-v2/candidate/bundle-${basePr + 60}`,
          candidateHead: 'remote-prepersist-head',
          baseMain: 'sim-main-000',
          sourcePrs: [basePr + 60],
          trailers: [],
          gateVerdict: 'pass',
          judgeVerdict: 'pass',
          written: true,
          landed: false,
          closedSourcePrs: [],
        },
      ],
    }),
    writeBundlePr: () => {
      prePersistWrites += 1;
      return { ok: true, bundlePr: 5998 };
    },
    updateBundlePr: ({ bundlePr }) => {
      prePersistUpdated = bundlePr;
      return { ok: true };
    },
  });
  const resF4Pre = runSmartMergeV2(
    [{ pr: basePr + 60, head: `h-${basePr + 60}`, files: [`src/f4-pre-${seed}.ts`], diffText: makeSimDiff(`src/f4-pre-${seed}.ts`, '0', '1'), judged: 'pass', receiptId: `r-${basePr + 60}` }],
    p4Pre,
    { statePath: f4PreLedger },
  );
  if (prePersistWrites !== 0 || prePersistUpdated !== 5999 || resF4Pre.bundles[0]?.bundlePr !== 5999 || !resF4Pre.bundles[0]?.landed) {
    throw new Error(`seed ${seed}: F4 pre-persist remote bundle reconciliation failed`);
  }

  return {
    seed,
    bundled,
    closed,
    restacks,
    parkedOnFault: resF2.parkedPrs.length,
    writeFailClosed: resF3.closedSourcePrs.length,
    restartCarried: resF4.carriedPrs.length,
    structuralCells,
    autoResolveRate,
    carryRate: resF4.metrics.carryRate,
  };
}

export const smartMergeV2Scenario: SimWorldScenario = {
  id: 'SUP-SMART-MERGE-V2',
  title: 'SMART-MERGE-V2 · 5 enhancements + 3 guards · seeds 1–5 + GitWorld',
  engines: ['legacy', 'graph'],
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'sup-smart-merge-v2-'));
    try {
      const rows: SeedRow[] = [];
      for (const seed of [1, 2, 3, 4, 5]) {
        rows.push(runSeed(seed, ctx.engine, tmpRoot));
      }
      ctx.recorder.event('smart-merge-v2', { engine: ctx.engine, seeds: rows.length, rows });
      return { ok: true };
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [smartMergeV2Scenario];
