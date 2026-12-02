import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { GitWorld } from './fixture.js';
import {
  classifyConflict,
  computeDeltaPatchId,
  gitAssembleBundleCandidate,
  isSecurity4Delta,
  loadSmartMergeV2Policy,
  loadSmartMergeV2State,
  parseSmartMergeV2Policy,
  runSmartMergeV2,
  type SmartMergeV2Delta,
  type SmartMergeV2Ports,
} from './v2.js';

const tempDirs: string[] = [];
const worlds: GitWorld[] = [];

afterEach(() => {
  while (worlds.length > 0) {
    worlds.pop()!.dispose();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempStatePath(name = 'ledger.json'): string {
  const dir = mkdtempSync(join(tmpdir(), 'smart-merge-v2-test-'));
  tempDirs.push(dir);
  return join(dir, name);
}

function makeUnifiedDiff(file: string, oldLine: string, newLine: string, startLine = 1): string {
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

function makePorts(overrides?: Partial<SmartMergeV2Ports> & {
  initialMain?: string;
}): {
  ports: SmartMergeV2Ports;
  calls: {
    gates: Array<{ candidateHead: string; prs: readonly number[]; lane: string }>;
    judgments: Array<{ candidateHead: string; prs: readonly number[]; lane: string }>;
    rejudges: Array<{ pr: number; head: string }>;
    assembled: Array<{ branch: string; baseMain: string; prs: readonly number[]; candidateHead: string }>;
    restacks: Array<{ branch: string; fromMain: string; toMain: string; candidateHead: string }>;
    bundlesWritten: Array<{ bundlePr: number; branch: string; candidateHead: string; baseMain: string; sourcePrs: readonly number[]; trailers: readonly string[] }>;
    landed: Array<{ pr: number; candidateHead: string; lane: string; baseMain: string }>;
    closed: Array<{ pr: number; bundlePr: number }>;
  };
  setMainHead: (head: string) => void;
} {
  let mainHead = overrides?.initialMain ?? 'main-000';
  let bundleSeq = 900;
  let headSeq = 0;

  const calls = {
    gates: [] as Array<{ candidateHead: string; prs: readonly number[]; lane: string }>,
    judgments: [] as Array<{ candidateHead: string; prs: readonly number[]; lane: string }>,
    rejudges: [] as Array<{ pr: number; head: string }>,
    assembled: [] as Array<{ branch: string; baseMain: string; prs: readonly number[]; candidateHead: string }>,
    restacks: [] as Array<{ branch: string; fromMain: string; toMain: string; candidateHead: string }>,
    bundlesWritten: [] as Array<{ bundlePr: number; branch: string; candidateHead: string; baseMain: string; sourcePrs: readonly number[]; trailers: readonly string[] }>,
    landed: [] as Array<{ pr: number; candidateHead: string; lane: string; baseMain: string }>,
    closed: [] as Array<{ pr: number; bundlePr: number }>,
  };

  const ports: SmartMergeV2Ports = {
    now: () => new Date('2026-12-01T00:00:00Z'),
    currentMainHead: () => mainHead,
    reconcileRemoteState: () => ({ ok: true }),
    assembleCandidate: ({ branch, baseMain, deltas }) => {
      headSeq += 1;
      const prs = deltas.map((d) => d.pr);
      const candidateHead = `cand-${baseMain}-${prs.join('-')}-${headSeq}`;
      calls.assembled.push({ branch, baseMain, prs, candidateHead });
      return { ok: true, candidateHead };
    },
    resolveConflict: ({ delta, kind }) => ({
      ok: true,
      newHead: `${delta.head}-resolved-${kind}`,
      resolvedPatchId: delta.patchId,
      reason: `auto-${kind}`,
    }),
    rejudge: (delta, head) => {
      calls.rejudges.push({ pr: delta.pr, head });
      return 'pass';
    },
    restackCandidate: ({ branch, fromMain, toMain, prs }) => {
      headSeq += 1;
      const candidateHead = `restacked-${toMain}-${prs.join('-')}-${headSeq}`;
      calls.restacks.push({ branch, fromMain, toMain, candidateHead });
      return { ok: true, candidateHead };
    },
    gateCandidate: ({ candidateHead, prs, lane }) => {
      calls.gates.push({ candidateHead, prs, lane });
      return 'pass';
    },
    judgeCandidate: ({ candidateHead, prs, lane }) => {
      calls.judgments.push({ candidateHead, prs, lane });
      return 'pass';
    },
    writeBundlePr: ({ branch, candidateHead, baseMain, sourcePrs, trailers }) => {
      bundleSeq += 1;
      calls.bundlesWritten.push({ bundlePr: bundleSeq, branch, candidateHead, baseMain, sourcePrs, trailers });
      return { ok: true, bundlePr: bundleSeq };
    },
    landPr: ({ pr, candidateHead, lane, baseMain }) => {
      calls.landed.push({ pr, candidateHead, lane, baseMain });
      mainHead = `main-after-${pr}-${calls.landed.length}`;
      return { ok: true, newMainHead: mainHead };
    },
    closeOriginalPr: (pr, bundlePr) => {
      calls.closed.push({ pr, bundlePr });
      return true;
    },
    ...overrides,
  };

  return {
    ports,
    calls,
    setMainHead: (head: string) => {
      mainHead = head;
    },
  };
}

describe('SMART-MERGE-V2 policy & classifiers', () => {
  test('shipped policy.yaml parses v2 section; missing/invalid throws fail-closed', () => {
    const policy = loadSmartMergeV2Policy();
    expect(policy.maxBundleDeltas).toBe(4);
    expect(policy.hotspotOverlapMin).toBe(2);
    expect(policy.maxRestackRetries).toBe(3);
    expect(policy.structuralRepairMinHits).toBe(2);
    expect(policy.generatedPatterns.length).toBeGreaterThan(0);
    expect(policy.lockfilePaths).toContain('bun.lock');
    expect(policy.appendPatterns).toContain('docs/changelog/**');
    expect(() => parseSmartMergeV2Policy('')).toThrow(/schema/i);
    expect(() =>
      parseSmartMergeV2Policy(
        'schema: smart-merge-policy/1\nv2:\n  max_bundle_deltas: 0\n  hotspot_overlap_min: 2\n  max_restack_retries: 3\n  structural_repair_min_hits: 2\n  generated_patterns: [a]\n  lockfile_paths: [b]\n  append_patterns: [c]\n',
      ),
    ).toThrow(/max_bundle_deltas/i);
  });

  test('classifies all 4 conflict kinds and detects security-4 paths', () => {
    const policy = loadSmartMergeV2Policy();
    expect(classifyConflict(['src/generated/client.ts'], policy)).toBe('generated');
    expect(classifyConflict(['bun.lock'], policy)).toBe('lockfile');
    expect(classifyConflict(['docs/changelog/release.md'], policy)).toBe('append');
    expect(classifyConflict(['src/kit/smart-merge/v2.ts'], policy)).toBe('semantic');

    expect(isSecurity4Delta({ files: ['src/auth/jwt.ts'] })).toBe(true);
    expect(isSecurity4Delta({ files: ['src/kit/foo.ts'], security4: true })).toBe(true);
    expect(isSecurity4Delta({ files: ['src/kit/foo.ts'] })).toBe(false);
  });

  test('patch-id uses real git patch-id --stable, is invariant to hunk line numbers, and fails closed on empty diff', () => {
    const p1 = computeDeltaPatchId(makeUnifiedDiff('src/foo.ts', 'const x = 1;', 'const x = 2;', 1));
    const p2 = computeDeltaPatchId(makeUnifiedDiff('src/foo.ts', 'const x = 1;', 'const x = 2;', 85));
    const p3 = computeDeltaPatchId(makeUnifiedDiff('src/foo.ts', 'const x = 1;', 'const x = 3;', 85));
    expect(p1).toMatch(/^[0-9a-f]{40}$/);
    expect(p1).toBe(p2);
    expect(p1).not.toBe(p3);
    expect(() => computeDeltaPatchId('')).toThrow(/stable patch-id/i);
    expect(() => computeDeltaPatchId('just plain text without git diff header')).toThrow(/stable patch-id/i);
  });

  test('fails closed when a delta provides neither 40-hex patchId nor valid diffText', () => {
    const statePath = makeTempStatePath();
    const { ports } = makePorts();
    expect(() =>
      runSmartMergeV2(
        [{ pr: 111, head: 'h111', files: ['src/a.ts'], judged: 'pass' }],
        ports,
        { statePath },
      ),
    ).toThrow(/requires explicit git stable patchId or diffText/i);
  });
});

describe('SMART-MERGE-V2 golden path: 5 enhancements + 3 guards + metrics', () => {
  test('patch-id dedupe/carry, 4 conflict recipes, disjoint bundle with trailers (1 gate+1 judge), security-4 solo, hotspot serial train + structural repair', () => {
    const statePath = makeTempStatePath();
    const lockDiff = makeUnifiedDiff('bun.lock', 'pkg@1.0.0', 'pkg@1.0.1', 1);
    const sameLockDiffShifted = makeUnifiedDiff('bun.lock', 'pkg@1.0.0', 'pkg@1.0.1', 42);
    const genDiff = makeUnifiedDiff('src/generated/routes.ts', 'old', 'new', 10);
    const appendDiff = makeUnifiedDiff('docs/changelog/2026-12.md', '- prev', '- next', 5);
    const semanticDiff = makeUnifiedDiff('src/kit/worker/loop.ts', 'step(1)', 'step(2)', 30);
    const secDiff = makeUnifiedDiff('src/auth/policy.ts', 'deny()', 'allow()', 3);
    const hot1Diff = makeUnifiedDiff('src/runtime/coordinator.ts', 'a=1', 'a=2', 1);
    const hot2Diff = makeUnifiedDiff('src/runtime/coordinator.ts', 'b=1', 'b=2', 20);
    const hot3Diff = makeUnifiedDiff('src/runtime/coordinator.ts', 'c=1', 'c=2', 40);

    // Pre-seed Run 0 state with persisted pass receipt for genDiff (so Run 1 carries it onto pending PR 204)
    const { ports: seedPorts } = makePorts();
    const seedRes = runSmartMergeV2(
      [{ pr: 199, head: 'h199', cell: 'CELL-SEED', files: ['src/generated/routes.ts'], diffText: genDiff, judged: 'pass', receiptId: 'rec-seed-gen' }],
      seedPorts,
      { statePath },
    );
    expect(seedRes.closedSourcePrs).toEqual([199]);

    const { ports, calls } = makePorts();
    const deltas: SmartMergeV2Delta[] = [
      // Healthy lockfile conflict -> auto-resolved without rejudge -> bundled
      { pr: 201, head: 'h201', cell: 'CELL-201', files: ['bun.lock'], diffText: lockDiff, judged: 'pass', receiptId: 'rec-201', conflictFiles: ['bun.lock'] },
      // Duplicate patch-id of PR 201 (different hunk line) -> deduped
      { pr: 202, head: 'h202', cell: 'CELL-202', files: ['bun.lock'], diffText: sameLockDiffShifted, judged: 'pass', receiptId: 'rec-202' },
      // Append-only conflict -> auto-resolved without rejudge -> bundled
      { pr: 203, head: 'h203', cell: 'CELL-203', files: ['docs/changelog/2026-12.md'], diffText: appendDiff, judged: 'pass', receiptId: 'rec-203', conflictFiles: ['docs/changelog/2026-12.md'] },
      // Generated conflict, initially judged: 'pending' -> carries rec-seed-gen by patch-id -> bundled!
      { pr: 204, head: 'h204', cell: 'CELL-204', files: ['src/generated/routes.ts'], diffText: genDiff, judged: 'pending', conflictFiles: ['src/generated/routes.ts'] },
      // Semantic conflict -> auto-resolved AND mandatory rejudge called -> bundled
      { pr: 205, head: 'h205', cell: 'CELL-205', files: ['src/kit/worker/loop.ts'], diffText: semanticDiff, judged: 'pass', receiptId: 'rec-205', conflictFiles: ['src/kit/worker/loop.ts'] },
      // Security-4 PR -> strictly solo lane (never in bundle)
      { pr: 206, head: 'h206', cell: 'CELL-SEC', files: ['src/auth/policy.ts'], diffText: secDiff, judged: 'pass', receiptId: 'rec-206' },
      // Hotspot file hit 3 times -> serial train + structural repair cell proposal
      { pr: 207, head: 'h207', cell: 'CELL-H1', files: ['src/runtime/coordinator.ts'], diffText: hot1Diff, judged: 'pass', receiptId: 'rec-207' },
      { pr: 208, head: 'h208', cell: 'CELL-H2', files: ['src/runtime/coordinator.ts'], diffText: hot2Diff, judged: 'pass', receiptId: 'rec-208' },
      { pr: 209, head: 'h209', cell: 'CELL-H3', files: ['src/runtime/coordinator.ts'], diffText: hot3Diff, judged: 'pass', receiptId: 'rec-209' },
    ];

    const res = runSmartMergeV2(deltas, ports, { statePath });
    expect(res.dedupedPrs).toEqual([202]);
    expect(res.carriedPrs).toContain(204);
    expect(
      res.events.some((e) => e.kind === 'receipt-carried' && e.pr === 204 && e.detail.includes('rec-seed-gen')),
    ).toBe(true);
    expect(res.parkedPrs).toEqual([]);
    expect(res.securitySoloPrs).toEqual([206]);
    expect(res.serialTrainPrs).toEqual([207, 208, 209]);
    expect(res.structuralRepairCells).toHaveLength(1);
    expect(res.structuralRepairCells[0]!.file).toBe('src/runtime/coordinator.ts');
    expect(res.structuralRepairCells[0]!.hittingPrs).toEqual([207, 208, 209]);

    // Disjoint bundle PR contains 201, 203, 204, 205 with trailers and 1 bundle gate + 1 bundle judge
    expect(res.bundles).toHaveLength(1);
    const bundle = res.bundles[0]!;
    expect(bundle.sourcePrs).toEqual([201, 203, 204, 205]);
    expect(bundle.written).toBe(true);
    expect(bundle.landed).toBe(true);
    expect(bundle.closedSourcePrs).toEqual([201, 203, 204, 205]);
    expect(bundle.trailers.some((t) => t.startsWith('Source-PR: #201'))).toBe(true);
    expect(bundle.trailers.some((t) => t.startsWith('Source-Cell: CELL-205'))).toBe(true);
    expect(calls.rejudges.map((r) => r.pr)).toEqual([201, 203, 204, 205]);
    expect(calls.gates.some((g) => g.lane === 'bundle')).toBe(true);
    expect(calls.judgments.some((j) => j.lane === 'bundle')).toBe(true);
    expect(calls.bundlesWritten[0]!.candidateHead).toBe(bundle.candidateHead!);
    expect(calls.landed.find((l) => l.lane === 'bundle')!.candidateHead).toBe(bundle.candidateHead!);

    // Metrics & ledger persistence
    expect(res.metrics.conflictsTotal).toBe(4);
    expect(res.metrics.conflictsAutoResolved).toBe(4);
    expect(res.metrics.autoResolveRate).toBe(1);
    expect(res.metrics.carryHits).toBe(8);
    expect(res.metrics.carryRate).toBe(1);
    expect(existsSync(statePath)).toBe(true);
    const loaded = loadSmartMergeV2State(statePath);
    expect(loaded.landedPrs).toContain(201);
    expect(loaded.landedPrs).toContain(206);
    expect(loaded.closedPrs).toEqual(expect.arrayContaining([201, 203, 204, 205]));
  });

  test('real GitWorld end-to-end: assembles real git candidate commits with trailers, restacks on concurrent main move, and lands actual file contents', () => {
    const world = new GitWorld();
    worlds.push(world);
    const statePath = makeTempStatePath('gitworld-ledger.json');

    const c1 = world.onBranch('pr-101', { 'src/mod1.ts': 'export const m1 = 1;\n' }, 'pr 101', 'origin/main');
    const c2 = world.onBranch('pr-102', { 'src/mod2.ts': 'export const m2 = 2;\n' }, 'pr 102', 'origin/main');
    const diff1 = world.authorRun(['show', '--format=', c1]).stdout;
    const diff2 = world.authorRun(['show', '--format=', c2]).stdout;

    // Advance origin/main concurrently BEFORE verification completes
    const base0 = world.remoteHead('main');
    const main1 = world.onMain({ 'src/main-move.ts': 'export const moved = true;\n' }, 'concurrent main move');

    // Sync land repo to base0 first, then simulate concurrent move mid-gate
    world.landRun(['fetch', 'origin']);
    let gateCount = 0;
    let currentSeenHead = base0;

    const deltas: SmartMergeV2Delta[] = [
      { pr: 101, head: c1, cell: 'CELL-GW-1', files: ['src/mod1.ts'], diffText: diff1, judged: 'pass', receiptId: 'rec-gw-1' },
      { pr: 102, head: c2, cell: 'CELL-GW-2', files: ['src/mod2.ts'], diffText: diff2, judged: 'pass', receiptId: 'rec-gw-2' },
    ];

    const ports: SmartMergeV2Ports = {
      git: world.landRun,
      currentMainHead: () => currentSeenHead,
      reconcileRemoteState: () => ({ ok: true }),
      assembleCandidate: ({ branch, baseMain, deltas: dList, trailers }) =>
        gitAssembleBundleCandidate(world.landRun, { branch, baseMain, deltas: dList, trailers }),
      resolveConflict: () => ({ ok: false, reason: 'unexpected' }),
      rejudge: () => 'pass',
      restackCandidate: ({ branch, toMain, deltas: dList, trailers }) => {
        world.landRun(['fetch', 'origin']);
        return gitAssembleBundleCandidate(world.landRun, { branch, baseMain: toMain, deltas: dList, trailers });
      },
      gateCandidate: ({ candidateHead }) => {
        gateCount += 1;
        // Verify candidate commit really contains both PR files in git tree
        const mod1 = world.landRun(['show', `${candidateHead}:src/mod1.ts`]).stdout;
        const mod2 = world.landRun(['show', `${candidateHead}:src/mod2.ts`]).stdout;
        if (!mod1.includes('m1 = 1') || !mod2.includes('m2 = 2')) return 'fail';
        if (gateCount === 1) {
          // Concurrent main advance occurs during first gate run!
          currentSeenHead = main1;
        }
        return 'pass';
      },
      judgeCandidate: () => 'pass',
      writeBundlePr: () => ({ ok: true, bundlePr: 777 }),
      landPr: ({ candidateHead }) => {
        world.landRun(['checkout', '-B', 'land-target', 'origin/main']);
        world.landRun(['merge', '--ff-only', candidateHead]);
        world.landRun(['push', 'origin', 'land-target:main']);
        return { ok: true, newMainHead: world.remoteHead('main') };
      },
      closeOriginalPr: () => true,
    };

    const res = runSmartMergeV2(deltas, ports, { statePath });
    expect(res.bundles).toHaveLength(1);
    expect(res.bundles[0]!.landed).toBe(true);
    // Gate & judge MUST re-run after restack onto main1
    expect(res.metrics.restacks).toBeGreaterThanOrEqual(1);
    expect(res.metrics.gatesRun).toBe(2);
    expect(res.metrics.judgmentsRun).toBe(2);
    expect(res.closedSourcePrs).toEqual([101, 102]);
    // Verify real files + commit trailer on origin/main
    expect(world.show('main', 'src/mod1.ts')).toContain('export const m1 = 1;');
    expect(world.show('main', 'src/mod2.ts')).toContain('export const m2 = 2;');
    expect(world.show('main', 'src/main-move.ts')).toContain('export const moved = true;');
    const commitMsg = world.landRun(['log', '-1', '--format=%B', 'origin/main']).stdout;
    expect(commitMsg).toContain('Source-PR: #101');
    expect(commitMsg).toContain('Source-PR: #102');
  });
});

describe('SMART-MERGE-V2 failure paths & safety fixes', () => {
  test('1) concurrent main move -> restacks candidate branch ONLY while preserving deltas & carried receipts', () => {
    const statePath = makeTempStatePath();
    let seen = 0;
    const { ports, calls, setMainHead } = makePorts({
      initialMain: 'main-initial',
      currentMainHead: () => {
        seen += 1;
        // Advance main after bundle assembly before gate
        if (seen >= 2) {
          setMainHead('main-concurrent-move');
          return 'main-concurrent-move';
        }
        return 'main-initial';
      },
    });
    const d1 = makeUnifiedDiff('src/a.ts', 'a1', 'a2', 1);
    const d2 = makeUnifiedDiff('src/b.ts', 'b1', 'b2', 1);
    const res = runSmartMergeV2(
      [
        { pr: 301, head: 'h301', files: ['src/a.ts'], diffText: d1, judged: 'pass', receiptId: 'r301' },
        { pr: 302, head: 'h302', files: ['src/b.ts'], diffText: d2, judged: 'pass', receiptId: 'r302' },
      ],
      ports,
      { statePath },
    );
    expect(res.metrics.restacks).toBe(1);
    expect(calls.restacks).toHaveLength(1);
    expect(calls.restacks[0]!.fromMain).toBe('main-initial');
    expect(calls.restacks[0]!.toMain).toBe('main-concurrent-move');
    expect(calls.gates[0]!.candidateHead).toBe(calls.restacks[0]!.candidateHead);
    expect(res.closedSourcePrs).toEqual([301, 302]);
  });

  test('1b) post-gate concurrent main move re-runs BOTH gateCandidate and judgeCandidate on new candidateHead before writeBundlePr/landPr', () => {
    const statePath = makeTempStatePath();
    const { ports, calls, setMainHead } = makePorts({
      initialMain: 'main-0',
      gateCandidate: ({ candidateHead, prs, lane }) => {
        calls.gates.push({ candidateHead, prs, lane });
        if (calls.gates.length === 1) {
          setMainHead('main-moved-during-gate');
        }
        return 'pass';
      },
    });
    const res = runSmartMergeV2(
      [{ pr: 351, head: 'h351', files: ['src/g.ts'], diffText: makeUnifiedDiff('src/g.ts', '1', '2'), judged: 'pass', receiptId: 'r351' }],
      ports,
      { statePath },
    );
    expect(res.metrics.restacks).toBe(1);
    expect(res.metrics.gatesRun).toBe(2);
    expect(res.metrics.judgmentsRun).toBe(2);
    const restackedHead = calls.restacks[0]!.candidateHead;
    expect(calls.gates[1]!.candidateHead).toBe(restackedHead);
    expect(calls.judgments[1]!.candidateHead).toBe(restackedHead);
    expect(calls.bundlesWritten[0]!.candidateHead).toBe(restackedHead);
    expect(calls.bundlesWritten[0]!.baseMain).toBe('main-moved-during-gate');
    expect(calls.landed[0]!.candidateHead).toBe(restackedHead);
  });

  test('1c) restack failure aborts bundle fail-closed without writing or landing any PR', () => {
    const statePath = makeTempStatePath();
    const { ports, calls, setMainHead } = makePorts({
      initialMain: 'main-0',
      gateCandidate: ({ candidateHead, prs, lane }) => {
        calls.gates.push({ candidateHead, prs, lane });
        setMainHead('main-conflicting');
        return 'pass';
      },
      restackCandidate: () => ({ ok: false, candidateHead: '', reason: 'cherry-pick conflict on restack' }),
    });
    const res = runSmartMergeV2(
      [{ pr: 361, head: 'h361', files: ['src/x.ts'], diffText: makeUnifiedDiff('src/x.ts', 'a', 'b'), judged: 'pass', receiptId: 'r361' }],
      ports,
      { statePath },
    );
    expect(res.bundles).toHaveLength(1);
    expect(res.bundles[0]!.written).toBe(false);
    expect(res.bundles[0]!.landed).toBe(false);
    expect(res.bundles[0]!.error).toBe('cherry-pick conflict on restack');
    expect(calls.bundlesWritten).toHaveLength(0);
    expect(calls.landed).toHaveLength(0);
    expect(calls.closed).toHaveLength(0);
    expect(
      res.events.some((e) => e.kind === 'candidate-restack-failed' && e.detail.includes('cherry-pick conflict on restack')),
    ).toBe(true);
  });

  test('2) conflict resolution failure -> parks failed delta with rejudgeRequired while healthy deltas still bundle', () => {
    const statePath = makeTempStatePath();
    const { ports } = makePorts({
      resolveConflict: ({ delta, kind }) =>
        delta.pr === 401
          ? { ok: false, reason: 'semantic conflict needs human decision' }
          : { ok: true, newHead: `${delta.head}-${kind}`, reason: 'ok' },
    });
    const res = runSmartMergeV2(
      [
        { pr: 401, head: 'h401', files: ['src/core.ts'], diffText: makeUnifiedDiff('src/core.ts', '1', '2'), judged: 'pass', conflictFiles: ['src/core.ts'] },
        { pr: 402, head: 'h402', files: ['src/healthy.ts'], diffText: makeUnifiedDiff('src/healthy.ts', 'a', 'b'), judged: 'pass', receiptId: 'r402' },
      ],
      ports,
      { statePath },
    );
    expect(res.parkedPrs).toEqual([401]);
    expect(res.closedSourcePrs).toEqual([402]);
    expect(res.state.parkedPrs['401']!.rejudgeRequired).toBe(true);
    expect(res.metrics.conflictParked).toBe(1);
  });

  test('3) PR write failure -> original PRs stay OPEN (0 closed) and failure is recorded', () => {
    const statePath = makeTempStatePath();
    const { ports, calls } = makePorts({
      writeBundlePr: () => ({ ok: false, error: 'GitHub 502 creating PR' }),
    });
    const res = runSmartMergeV2(
      [
        { pr: 501, head: 'h501', files: ['src/p1.ts'], diffText: makeUnifiedDiff('src/p1.ts', 'x', 'y'), judged: 'pass', receiptId: 'r501' },
        { pr: 502, head: 'h502', files: ['src/p2.ts'], diffText: makeUnifiedDiff('src/p2.ts', 'x', 'y'), judged: 'pass', receiptId: 'r502' },
      ],
      ports,
      { statePath },
    );
    expect(res.closedSourcePrs).toEqual([]);
    expect(calls.closed).toHaveLength(0);
    expect(calls.landed).toHaveLength(0);
    expect(res.bundles[0]!.written).toBe(false);
    expect(res.bundles[0]!.error).toBe('GitHub 502 creating PR');
    expect(res.events.some((e) => e.kind === 'bundle-write-failed')).toBe(true);
  });

  test('4) mid-run restart -> carries persisted pass receipts ONLY for pending deltas, rejects judged=fail, and retries unclosed PRs after crash without duplicate land', () => {
    const statePath = makeTempStatePath();
    const dCarry = makeUnifiedDiff('src/carry.ts', 'old', 'new', 1);
    const dFailOverride = makeUnifiedDiff('src/fail-check.ts', 'old', 'new', 1);
    const dCrash = makeUnifiedDiff('src/crash.ts', 'old', 'new', 1);

    // Run 1a: land 601 (dCarry) and 602 (dFailOverride) cleanly to seed persisted pass receipts
    const { ports: ports1a } = makePorts();
    runSmartMergeV2(
      [
        { pr: 601, head: 'h601', files: ['src/carry.ts'], diffText: dCarry, judged: 'pass', receiptId: 'rec-601' },
        { pr: 602, head: 'h602', files: ['src/fail-check.ts'], diffText: dFailOverride, judged: 'pass', receiptId: 'rec-602' },
      ],
      ports1a,
      { statePath },
    );

    // Run 1b: land PR 604 + PR 605 in a bundle, simulate failure inside closeOriginalPr for 605 after 604 is closed
    let closedFirstAttempt = 0;
    const { ports: portsCrash, calls: crashCalls } = makePorts({
      closeOriginalPr: (pr, bundlePr) => {
        crashCalls.closed.push({ pr, bundlePr });
        closedFirstAttempt += 1;
        if (pr === 605) {
          throw new Error('process killed mid-close');
        }
        return true;
      },
    });
    const crashRes = runSmartMergeV2(
      [
        { pr: 604, head: 'h604', files: ['src/c1.ts'], diffText: dCrash, judged: 'pass', receiptId: 'rec-604' },
        { pr: 605, head: 'h605', files: ['src/c2.ts'], diffText: makeUnifiedDiff('src/c2.ts', 'a', 'b'), judged: 'pass', receiptId: 'rec-605' },
      ],
      portsCrash,
      { statePath },
    );
    expect(closedFirstAttempt).toBe(2);
    expect(crashRes.closedSourcePrs).toEqual([604]);
    expect(crashRes.events.some((e) => e.kind === 'source-pr-close-failed' && e.pr === 605)).toBe(true);

    // Confirm incremental persistence saved landedPrs (604, 605) and closedPrs ([601, 602, 604]) BEFORE crash
    const midState = loadSmartMergeV2State(statePath);
    expect(midState.landedPrs).toEqual(expect.arrayContaining([604, 605]));
    expect(midState.closedPrs).toContain(604);
    expect(midState.closedPrs).not.toContain(605);
    expect(midState.bundles.some((b) => b.landed && b.sourcePrs.includes(605))).toBe(true);

    // Run 2 (restart):
    // - 604 & 605 are skipped from re-landing, AND startup retry closes 605 cleanly!
    // - 606 carries rec-601 (same diffText shifted lines, judged: 'pending')
    // - 607 has dFailOverride + judged: 'fail' -> MUST NOT carry rec-602!
    const { ports: ports2, calls: calls2 } = makePorts();
    const dCarryShifted = makeUnifiedDiff('src/carry.ts', 'old', 'new', 77);
    const res2 = runSmartMergeV2(
      [
        { pr: 604, head: 'h604', files: ['src/c1.ts'], diffText: dCrash, judged: 'pass', receiptId: 'rec-604' },
        { pr: 605, head: 'h605', files: ['src/c2.ts'], diffText: makeUnifiedDiff('src/c2.ts', 'a', 'b'), judged: 'pass', receiptId: 'rec-605' },
        { pr: 606, head: 'h606', files: ['src/carry.ts'], diffText: dCarryShifted, judged: 'pending' },
        { pr: 607, head: 'h607', files: ['src/fail-check.ts'], diffText: dFailOverride, judged: 'fail' },
      ],
      ports2,
      { statePath },
    );

    // 604 & 605 not re-landed; 605 auto-closed at startup!
    expect(res2.events.filter((e) => e.kind === 'restart-skipped-landed').map((e) => e.pr)).toEqual([604, 605]);
    expect(res2.closedSourcePrs).toContain(605);
    expect(res2.closedSourcePrs).toContain(606);
    expect(res2.closedSourcePrs).not.toContain(607);
    expect(calls2.landed.flatMap((l) => l.pr)).not.toContain(604);
    expect(calls2.landed.flatMap((l) => l.pr)).not.toContain(605);

    // 606 carried pass; 607 rejected carry & overwrote persisted receipt to fail
    expect(res2.carriedPrs).toEqual([606]);
    expect(res2.events.some((e) => e.kind === 'receipt-carry-rejected' && e.pr === 607)).toBe(true);
    expect(calls2.bundlesWritten).toHaveLength(1);
    expect(calls2.bundlesWritten[0]!.sourcePrs).toEqual([606]);

    const afterState = JSON.parse(readFileSync(statePath, 'utf8'));
    const failPatchId = computeDeltaPatchId(dFailOverride);
    expect(afterState.receiptsByPatchId[failPatchId].judged).toBe('fail');
  });

  test('5) corrupted or invalid ledger fails closed without falling back to emptyState, and atomic writes leave no orphan temp files', () => {
    const statePath = makeTempStatePath('atomic.json');
    const { ports } = makePorts();
    runSmartMergeV2(
      [{ pr: 701, head: 'h701', files: ['src/atom.ts'], diffText: makeUnifiedDiff('src/atom.ts', '1', '2'), judged: 'pass', receiptId: 'r701' }],
      ports,
      { statePath },
    );
    expect(readdirSync(dirname(statePath))).toEqual(['atomic.json']);

    writeFileSync(statePath, '{corrupted json');
    expect(() => loadSmartMergeV2State(statePath)).toThrow(/corrupted ledger/i);

    writeFileSync(statePath, JSON.stringify({ schema: 1 }));
    expect(() => loadSmartMergeV2State(statePath)).toThrow(/invalid ledger schema/i);

    writeFileSync(
      statePath,
      JSON.stringify({
        schema: 1,
        receiptsByPatchId: { 'not-40-hex': { patchId: 'not-40-hex', receiptId: 'x', judged: 'pass', sourcePr: 1, recordedAt: 'now' } },
        landedPrs: [],
        closedPrs: [],
        landedBundleByPr: {},
        parkedPrs: {},
        hotspotHitCounts: {},
        bundles: [],
      }),
    );
    expect(() => loadSmartMergeV2State(statePath)).toThrow(/invalid ledger schema/i);

    writeFileSync(
      statePath,
      JSON.stringify({
        schema: 1,
        receiptsByPatchId: {},
        landedPrs: [],
        closedPrs: [],
        landedBundleByPr: {},
        parkedPrs: {},
        hotspotHitCounts: {},
        bundles: [
          {
            bundlePr: 901,
            candidateBranch: 'smart-merge-v2/candidate/bundle-1',
            candidateHead: 12345,
            baseMain: 'main-0',
            sourcePrs: [1],
            trailers: [],
            gateVerdict: 'pass',
            judgeVerdict: 'pass',
            written: true,
            landed: false,
            closedSourcePrs: [],
          },
        ],
      }),
    );
    expect(() => loadSmartMergeV2State(statePath)).toThrow(/invalid ledger schema/i);

    writeFileSync(
      statePath,
      JSON.stringify({
        schema: 1,
        receiptsByPatchId: {},
        landedPrs: [],
        closedPrs: [],
        landedBundleByPr: {},
        parkedPrs: {},
        hotspotHitCounts: {},
        bundles: [
          {
            bundlePr: 901,
            candidateBranch: 'smart-merge-v2/candidate/bundle-1',
            candidateHead: 'abc',
            baseMain: 'main-0',
            sourcePrs: [1],
            trailers: [],
            gateVerdict: 'pass',
            judgeVerdict: 'pass',
            written: true,
            landed: false,
            closedSourcePrs: [],
            error: { nested: true },
          },
        ],
      }),
    );
    expect(() => loadSmartMergeV2State(statePath)).toThrow(/invalid ledger schema/i);

    writeFileSync(statePath, JSON.stringify({ schema: 999, landedPrs: [] }));
    expect(() => loadSmartMergeV2State(statePath)).toThrow(/invalid ledger schema/i);
  });

  test('6) written unlanded bundle PR is reused on restart (0 duplicate writeBundlePr), and post-land pre-persist crash reconciles remotely without duplicate land', () => {
    const statePath = makeTempStatePath('resume-bundle.json');
    const deltas: SmartMergeV2Delta[] = [
      { pr: 711, head: 'h711', files: ['src/u1.ts'], diffText: makeUnifiedDiff('src/u1.ts', 'a', 'b'), judged: 'pass', receiptId: 'r711' },
      { pr: 712, head: 'h712', files: ['src/u2.ts'], diffText: makeUnifiedDiff('src/u2.ts', 'c', 'd'), judged: 'pass', receiptId: 'r712' },
    ];

    // Run A: writeBundlePr succeeds (#901), landPr fails before landing -> persisted bundle has written=true, landed=false
    const { ports: pFailLand, calls: cFailLand } = makePorts({
      landPr: () => ({ ok: false, error: 'transient merge queue timeout' }),
    });
    const resFail = runSmartMergeV2(deltas, pFailLand, { statePath });
    expect(cFailLand.bundlesWritten).toHaveLength(1);
    expect(resFail.bundles[0]!.written).toBe(true);
    expect(resFail.bundles[0]!.landed).toBe(false);

    // Run B: restart -> reuses bundlePr #901 via updateBundlePr and lands ONCE without calling writeBundlePr again!
    const updatedBundles: number[] = [];
    const { ports: pResume, calls: cResume } = makePorts({
      updateBundlePr: ({ bundlePr }) => {
        updatedBundles.push(bundlePr);
        return { ok: true };
      },
    });
    const resResume = runSmartMergeV2(deltas, pResume, { statePath });
    expect(cResume.bundlesWritten).toHaveLength(0);
    expect(updatedBundles).toEqual([901]);
    expect(resResume.events.some((e) => e.kind === 'bundle-reused' && e.pr === 901)).toBe(true);
    expect(resResume.bundles[0]!.bundlePr).toBe(901);
    expect(resResume.bundles[0]!.landed).toBe(true);
    expect(resResume.closedSourcePrs).toEqual([711, 712]);

    // Case B: crash right after remote land BEFORE local landed=true persist -> reconcileRemoteState prevents duplicate land
    const statePathCrashLand = makeTempStatePath('crash-land.json');
    const deltasRemote: SmartMergeV2Delta[] = [
      { pr: 721, head: 'h721', files: ['src/r1.ts'], diffText: makeUnifiedDiff('src/r1.ts', 'x', 'y'), judged: 'pass', receiptId: 'r721' },
    ];
    const { ports: pPreLand } = makePorts({
      landPr: () => {
        throw new Error('process killed right after remote merge before local persist');
      },
    });
    expect(() => runSmartMergeV2(deltasRemote, pPreLand, { statePath: statePathCrashLand })).toThrow(/killed right after remote merge/);
    const landedRemotelyState = loadSmartMergeV2State(statePathCrashLand);
    expect(landedRemotelyState.bundles[0]!.written).toBe(true);
    expect(landedRemotelyState.bundles[0]!.landed).toBe(false);

    const { ports: pReconcile, calls: cReconcile } = makePorts({
      reconcileRemoteState: ({ bundles }) => ({
        ok: true,
        landedBundles: bundles.map((b) => b.bundlePr),
      }),
    });
    const resReconciled = runSmartMergeV2(deltasRemote, pReconcile, { statePath: statePathCrashLand });
    expect(cReconcile.bundlesWritten).toHaveLength(0);
    expect(cReconcile.landed).toHaveLength(0);
    expect(resReconciled.closedSourcePrs).toEqual([721]);
    expect(resReconciled.events.some((e) => e.kind === 'remote-reconciled')).toBe(true);
  });

  test('7) semantic repair rejudge failure immediately invalidates stored pass receipt so restart pending delta stays blocked', () => {
    const statePath = makeTempStatePath('semantic-fail.json');
    const semDiff = makeUnifiedDiff('src/kit/worker/sem-fail.ts', 'v1', 'v2');

    // Seed stored pass receipt for patchId
    const { ports: pSeed } = makePorts();
    runSmartMergeV2(
      [{ pr: 801, head: 'h801', files: ['src/kit/worker/sem-fail.ts'], diffText: semDiff, judged: 'pass', receiptId: 'rec-old-pass' }],
      pSeed,
      { statePath },
    );

    // Run with semantic conflict where rejudge fails
    const { ports: pRejudgeFail } = makePorts({
      rejudge: () => 'fail',
    });
    const res1 = runSmartMergeV2(
      [{ pr: 802, head: 'h802', files: ['src/kit/worker/sem-fail.ts'], diffText: semDiff, judged: 'pass', conflictFiles: ['src/kit/worker/sem-fail.ts'] }],
      pRejudgeFail,
      { statePath },
    );
    expect(res1.parkedPrs).toEqual([802]);
    expect(res1.closedSourcePrs).toEqual([]);
    const midState = loadSmartMergeV2State(statePath);
    const patchId = computeDeltaPatchId(semDiff);
    expect(midState.receiptsByPatchId[patchId]!.judged).toBe('fail');

    // Restart with a pending PR for the same patchId -> MUST NOT carry old rec-old-pass!
    const { ports: pRestart, calls: cRestart } = makePorts();
    const res2 = runSmartMergeV2(
      [{ pr: 803, head: 'h803', files: ['src/kit/worker/sem-fail.ts'], diffText: semDiff, judged: 'pending' }],
      pRestart,
      { statePath },
    );
    expect(res2.carriedPrs).toEqual([]);
    expect(cRestart.bundlesWritten).toHaveLength(0);
    expect(res2.closedSourcePrs).toEqual([]);
  });

  test('8) duplicate patch-id with judged=fail blocks landing regardless of input order ([pass, fail] vs [fail, pass])', () => {
    const sharedDiffA = makeUnifiedDiff('src/shared-order.ts', 'before', 'after', 5);
    const sharedDiffB = makeUnifiedDiff('src/shared-order.ts', 'before', 'after', 99);

    for (const order of ['pass-first', 'fail-first'] as const) {
      const statePath = makeTempStatePath(`order-${order}.json`);
      const { ports: pSeed } = makePorts();
      runSmartMergeV2(
        [{ pr: 810, head: 'h810', files: ['src/shared-order.ts'], diffText: sharedDiffA, judged: 'pass', receiptId: 'rec-810' }],
        pSeed,
        { statePath },
      );

      const { ports, calls } = makePorts();
      const dPass: SmartMergeV2Delta = { pr: 811, head: 'h811', files: ['src/shared-order.ts'], diffText: sharedDiffA, judged: 'pass', receiptId: 'rec-811' };
      const dFail: SmartMergeV2Delta = { pr: 812, head: 'h812', files: ['src/shared-order.ts'], diffText: sharedDiffB, judged: 'fail' };
      const input = order === 'pass-first' ? [dPass, dFail] : [dFail, dPass];

      const res = runSmartMergeV2(input, ports, { statePath });
      expect(calls.bundlesWritten).toHaveLength(0);
      expect(calls.landed).toHaveLength(0);
      expect(res.closedSourcePrs).toEqual([]);
      expect(res.events.some((e) => e.kind === 'receipt-carry-rejected' && e.pr === 812)).toBe(true);
      const st = loadSmartMergeV2State(statePath);
      expect(st.receiptsByPatchId[computeDeltaPatchId(sharedDiffA)]!.judged).toBe('fail');
    }
  });

  test('9) gitAssembleBundleCandidate uses isolated worktree so dirty tracked and .gitignore files in caller repo stay 100% untouched even on conflicting/overwriting PRs', () => {
    const world = new GitWorld();
    worlds.push(world);
    world.onMain({ '.gitignore': 'secret.ignored\n', 'tracked.txt': 'base tracked\n' }, 'add gitignore and tracked');
    const c1 = world.onBranch(
      'pr-isolated-test',
      { 'src/clean-pr.ts': 'export const ok = 1;\n', 'secret.ignored': 'pr version of ignored\n' },
      'pr touching clean and ignored file',
      'origin/main',
    );
    const cConflict = world.onBranch('pr-conflict-base', { 'tracked.txt': 'side A\n' }, 'side A', 'origin/main');
    world.onMain({ 'tracked.txt': 'side B\n' }, 'side B');
    const baseMain = world.remoteHead('main');
    world.landRun(['fetch', 'origin']);

    // Caller worktree has uncommitted tracked change AND a .gitignore'd file whose path also appears in PR c1
    writeFileSync(join(world.land, 'tracked.txt'), '// uncommitted caller modification\n');
    writeFileSync(join(world.land, 'secret.ignored'), 'CALLER_LOCAL_SECRET\n');

    // Non-conflicting PR succeeds via isolated worktree without overwriting caller files
    const okRes = gitAssembleBundleCandidate(world.landRun, {
      branch: 'smart-merge-v2/candidate/isolated-ok',
      baseMain,
      deltas: [{ pr: 850, head: c1, patchId: computeDeltaPatchId(world.authorRun(['show', '--format=', c1]).stdout) }],
      trailers: ['Source-PR: #850'],
    });
    expect(okRes.ok).toBe(true);
    expect(readFileSync(join(world.land, 'tracked.txt'), 'utf8')).toBe('// uncommitted caller modification\n');
    expect(readFileSync(join(world.land, 'secret.ignored'), 'utf8')).toBe('CALLER_LOCAL_SECRET\n');

    // Conflicting PR fails merge cleanly inside isolated worktree and still leaves caller files untouched
    const failRes = gitAssembleBundleCandidate(world.landRun, {
      branch: 'smart-merge-v2/candidate/isolated-fail',
      baseMain,
      deltas: [{ pr: 851, head: cConflict, patchId: computeDeltaPatchId(world.authorRun(['show', '--format=', cConflict]).stdout) }],
      trailers: ['Source-PR: #851'],
    });
    expect(failRes.ok).toBe(false);
    expect(readFileSync(join(world.land, 'tracked.txt'), 'utf8')).toBe('// uncommitted caller modification\n');
    expect(readFileSync(join(world.land, 'secret.ignored'), 'utf8')).toBe('CALLER_LOCAL_SECRET\n');
  });

  test('10) updateBundlePr failure preserves existing remote head; reused bundle refuses stale head; reconcile failure aborts; pre-persist openBundles reconciles cleanly', () => {
    const statePath = makeTempStatePath('diverge-and-branches.json');
    const deltas: SmartMergeV2Delta[] = [
      { pr: 901, head: 'h901', files: ['src/d1.ts'], diffText: makeUnifiedDiff('src/d1.ts', 'a', 'b'), judged: 'pass', receiptId: 'r901' },
    ];

    // Run 1: writeBundlePr creates #901 on initial main, then landPr fails
    const { ports: p1 } = makePorts({
      initialMain: 'main-v1',
      landPr: () => ({ ok: false, error: 'transient land error' }),
    });
    const res1 = runSmartMergeV2(deltas, p1, { statePath });
    const confirmedRemoteHead = res1.bundles[0]!.candidateHead!;

    // Run 1b: main moves to main-v2, updateBundlePr FAILS -> MUST preserve confirmedRemoteHead (not new unpushed verified head)!
    const { ports: pUpdateFail, calls: cUpdateFail } = makePorts({
      initialMain: 'main-v2',
      updateBundlePr: () => ({ ok: false, error: 'GitHub push rejected' }),
    });
    const resUpdateFail = runSmartMergeV2(deltas, pUpdateFail, { statePath });
    expect(cUpdateFail.landed).toHaveLength(0);
    expect(resUpdateFail.bundles[0]!.candidateHead).toBe(confirmedRemoteHead);
    expect(loadSmartMergeV2State(statePath).bundles[0]!.candidateHead).toBe(confirmedRemoteHead);

    // Run 2 WITHOUT updateBundlePr AND after main moved -> candidateHead changed vs confirmedRemoteHead -> MUST FAIL CLOSED!
    const { ports: pDivergedNoUpdate, calls: cDiverged } = makePorts({
      initialMain: 'main-v2',
    });
    const resDiverged = runSmartMergeV2(deltas, pDivergedNoUpdate, { statePath });
    expect(cDiverged.landed).toHaveLength(0);
    expect(cDiverged.bundlesWritten).toHaveLength(0);
    expect(resDiverged.closedSourcePrs).toEqual([]);
    expect(resDiverged.events.some((e) => e.kind === 'bundle-write-failed' && e.detail.includes('stale remote head'))).toBe(true);

    // Mandatory reconcileRemoteState failure aborts BEFORE any assembly/write/land
    const { ports: pReconcileFail, calls: cRecFail } = makePorts({
      reconcileRemoteState: () => ({ ok: false, error: 'GitHub API unavailable' }),
    });
    expect(() => runSmartMergeV2(deltas, pReconcileFail, { statePath })).toThrow(/remote reconciliation failed/i);
    expect(cRecFail.assembled).toHaveLength(0);

    // Distinct branches across multi-bundle batch when batch 1 fails landing
    const multiState = makeTempStatePath('multi-branch.json');
    const multiDeltas: SmartMergeV2Delta[] = [1, 2, 3, 4, 5].map((i) => ({
      pr: 910 + i,
      head: `h${i}`,
      files: [`src/mb-${i}.ts`],
      diffText: makeUnifiedDiff(`src/mb-${i}.ts`, '0', String(i)),
      judged: 'pass',
      receiptId: `r-${910 + i}`,
    }));
    const { ports: pMulti } = makePorts({
      landPr: ({ pr }) => (pr === 901 ? { ok: false, error: 'first bundle failed' } : { ok: true }),
    });
    const resMulti = runSmartMergeV2(multiDeltas, pMulti, { statePath: multiState });
    expect(resMulti.bundles).toHaveLength(2);
    expect(resMulti.bundles[0]!.candidateBranch).not.toBe(resMulti.bundles[1]!.candidateBranch);
    expect(resMulti.bundles[0]!.landed).toBe(false);
    expect(resMulti.bundles[1]!.landed).toBe(true);

    // Crash right after remote writeBundlePr BEFORE local ledger persist -> openBundles reconciles & reuses without duplicate writeBundlePr
    const prePersistState = makeTempStatePath('pre-persist-write.json');
    const preDeltas: SmartMergeV2Delta[] = [
      { pr: 951, head: 'h951', files: ['src/pp.ts'], diffText: makeUnifiedDiff('src/pp.ts', '1', '2'), judged: 'pass', receiptId: 'r951' },
    ];
    const updatedRemotePrs: number[] = [];
    const { ports: pOpenRec, calls: cOpenRec } = makePorts({
      initialMain: 'main-pp',
      reconcileRemoteState: () => ({
        ok: true,
        openBundles: [
          {
            bundlePr: 999,
            candidateBranch: 'smart-merge-v2/candidate/bundle-951',
            candidateHead: 'stale-remote-head',
            baseMain: 'main-pp',
            sourcePrs: [951],
            trailers: [],
            gateVerdict: 'pass',
            judgeVerdict: 'pass',
            written: true,
            landed: false,
            closedSourcePrs: [],
          },
        ],
      }),
      updateBundlePr: ({ bundlePr }) => {
        updatedRemotePrs.push(bundlePr);
        return { ok: true };
      },
    });
    const resOpenRec = runSmartMergeV2(preDeltas, pOpenRec, { statePath: prePersistState });
    expect(cOpenRec.bundlesWritten).toHaveLength(0);
    expect(updatedRemotePrs).toEqual([999]);
    expect(resOpenRec.bundles[0]!.bundlePr).toBe(999);
    expect(resOpenRec.bundles[0]!.landed).toBe(true);
    expect(resOpenRec.closedSourcePrs).toEqual([951]);
  });

  test('11) empty reconcile response fails closed; openBundles overrides stale ledger head; partial overlap refuses duplicate bundle; semantic pass does not leak pre-repair patchId; checked-out target branch refused', () => {
    // 1. reconcileRemoteState returning without explicit ok:true must fail closed BEFORE assembly/land
    const emptyRecState = makeTempStatePath('empty-rec.json');
    const emptyDelta: SmartMergeV2Delta[] = [
      { pr: 961, head: 'h961', files: ['src/e1.ts'], diffText: makeUnifiedDiff('src/e1.ts', '1', '2'), judged: 'pass', receiptId: 'r961' },
    ];
    const { ports: pEmptyRec, calls: cEmptyRec } = makePorts({
      reconcileRemoteState: () => ({} as unknown as { ok: boolean }),
    });
    expect(() => runSmartMergeV2(emptyDelta, pEmptyRec, { statePath: emptyRecState })).toThrow(/remote reconciliation failed/i);
    expect(cEmptyRec.assembled).toHaveLength(0);

    // 2. Remote openBundles overrides stale local candidateHead before reuse check (refuses landing without updateBundlePr)
    const syncHeadState = makeTempStatePath('sync-open-head.json');
    const syncDeltas: SmartMergeV2Delta[] = [
      { pr: 962, head: 'h962', files: ['src/s2.ts'], diffText: makeUnifiedDiff('src/s2.ts', 'a', 'b'), judged: 'pass', receiptId: 'r962' },
    ];
    const { ports: pWriteFailLand } = makePorts({
      initialMain: 'main-s',
      landPr: () => ({ ok: false, error: 'deferred' }),
    });
    runSmartMergeV2(syncDeltas, pWriteFailLand, { statePath: syncHeadState });
    const { ports: pRemoteDiverged, calls: cRemoteDiverged } = makePorts({
      initialMain: 'main-s',
      reconcileRemoteState: () => ({
        ok: true,
        openBundles: [
          {
            bundlePr: 901,
            candidateBranch: 'smart-merge-v2/candidate/bundle-962',
            candidateHead: 'remote-older-commit-xyz',
            baseMain: 'main-older',
            sourcePrs: [962],
            trailers: [],
            gateVerdict: 'pass',
            judgeVerdict: 'pass',
            written: true,
            landed: false,
            closedSourcePrs: [],
          },
        ],
      }),
    });
    const resRemoteDiverged = runSmartMergeV2(syncDeltas, pRemoteDiverged, { statePath: syncHeadState });
    expect(cRemoteDiverged.landed).toHaveLength(0);
    expect(loadSmartMergeV2State(syncHeadState).bundles[0]!.candidateHead).toBe('remote-older-commit-xyz');
    expect(resRemoteDiverged.events.some((e) => e.kind === 'bundle-write-failed' && e.detail.includes('stale remote head'))).toBe(true);

    // 3. Partial overlap with an open unlanded bundle PR refuses creating a duplicate overlapping bundle
    const overlapState = makeTempStatePath('partial-overlap.json');
    const batch1: SmartMergeV2Delta[] = [
      { pr: 971, head: 'h971', files: ['src/ov1.ts'], diffText: makeUnifiedDiff('src/ov1.ts', '1', '2'), judged: 'pass', receiptId: 'r971' },
      { pr: 972, head: 'h972', files: ['src/ov2.ts'], diffText: makeUnifiedDiff('src/ov2.ts', '1', '2'), judged: 'pass', receiptId: 'r972' },
    ];
    const { ports: pOv1 } = makePorts({ landPr: () => ({ ok: false, error: 'hold' }) });
    runSmartMergeV2(batch1, pOv1, { statePath: overlapState });
    const batch2Overlap: SmartMergeV2Delta[] = [
      { pr: 972, head: 'h972', files: ['src/ov2.ts'], diffText: makeUnifiedDiff('src/ov2.ts', '1', '2'), judged: 'pass', receiptId: 'r972' },
      { pr: 973, head: 'h973', files: ['src/ov3.ts'], diffText: makeUnifiedDiff('src/ov3.ts', '1', '2'), judged: 'pass', receiptId: 'r973' },
    ];
    const { ports: pOv2, calls: cOv2 } = makePorts();
    const resOv2 = runSmartMergeV2(batch2Overlap, pOv2, { statePath: overlapState });
    expect(cOv2.bundlesWritten).toHaveLength(0);
    expect(cOv2.landed).toHaveLength(0);
    expect(resOv2.events.some((e) => e.kind === 'bundle-write-failed' && e.detail.includes('partially overlap'))).toBe(true);

    // 4a. Semantic repair (and non-semantic repair) that changes head without post-repair patchId MUST park fail-closed (never land stale patchId)
    const semLeakState = makeTempStatePath('semantic-no-leak.json');
    const preRepairDiff = makeUnifiedDiff('src/kit/worker/sem-leak.ts', 'v1', 'v2');
    const { ports: pSemPass, calls: cSemPass } = makePorts({
      resolveConflict: ({ delta }) => ({ ok: true, newHead: `${delta.head}-rewritten`, reason: 'repaired-changed-head' }),
      rejudge: () => 'pass',
    });
    const resSem = runSmartMergeV2(
      [{ pr: 981, head: 'h981', files: ['src/kit/worker/sem-leak.ts'], diffText: preRepairDiff, judged: 'pending', conflictFiles: ['src/kit/worker/sem-leak.ts'] }],
      pSemPass,
      { statePath: semLeakState },
    );
    expect(resSem.parkedPrs).toEqual([981]);
    expect(cSemPass.landed).toHaveLength(0);
    const preRepairId = computeDeltaPatchId(preRepairDiff);
    expect(loadSmartMergeV2State(semLeakState).receiptsByPatchId[preRepairId]).toBeUndefined();

    // 4b. Generated/lockfile/append repair that changes newHead rejudges + binds receipt & trailer to post-repair patchId
    const genState = makeTempStatePath('generated-rejudge.json');
    const genPreDiff = makeUnifiedDiff('pnpm-lock.yaml', 'a', 'b');
    const genPostDiff = makeUnifiedDiff('pnpm-lock.yaml', 'a', 'b-fixed');
    const genPostPatchId = computeDeltaPatchId(genPostDiff);
    let genRejudgeCalls = 0;
    const assembledDeltas: Array<{ pr: number; head: string; patchId: string }> = [];
    const { ports: pGen } = makePorts({
      resolveConflict: ({ delta }) => ({
        ok: true,
        newHead: `${delta.head}-regen`,
        resolvedDiffText: genPostDiff,
        reason: 'regenerated-lockfile',
      }),
      rejudge: () => {
        genRejudgeCalls++;
        return 'pass';
      },
      assembleCandidate: (input) => {
        assembledDeltas.push(...input.deltas);
        return { ok: true, candidateHead: `cand-${input.deltas.map((d) => d.pr).join('-')}` };
      },
    });
    const resGen = runSmartMergeV2(
      [{ pr: 982, head: 'h982', files: ['pnpm-lock.yaml'], diffText: genPreDiff, judged: 'pass', conflictFiles: ['pnpm-lock.yaml'] }],
      pGen,
      { statePath: genState },
    );
    expect(resGen.parkedPrs).toEqual([]);
    expect(genRejudgeCalls).toBe(1);
    expect(assembledDeltas[0]!.patchId).toBe(genPostPatchId);
    expect(loadSmartMergeV2State(genState).receiptsByPatchId[genPostPatchId]?.judged).toBe('pass');

    // 4c. Hotspot serial and security-4 solo lanes ALSO refuse landing PRs already held inside an open unlanded bundle PR
    const crossLaneState = makeTempStatePath('cross-lane-open-bundle.json');
    const { ports: pCrossHold } = makePorts({ landPr: () => ({ ok: false, error: 'hold-bundle' }) });
    runSmartMergeV2(
      [
        { pr: 983, head: 'h983', files: ['src/cl1.ts'], diffText: makeUnifiedDiff('src/cl1.ts', '1', '2'), judged: 'pass', receiptId: 'r983' },
        { pr: 984, head: 'h984', files: ['src/cl2.ts'], diffText: makeUnifiedDiff('src/cl2.ts', '1', '2'), judged: 'pass', receiptId: 'r984' },
      ],
      pCrossHold,
      { statePath: crossLaneState },
    );
    const { ports: pCrossRetry, calls: cCrossRetry } = makePorts();
    const resCrossRetry = runSmartMergeV2(
      [
        // PR 983 promoted to security4; PR 984 overlaps src/cl2.ts with PR 985 -> serialLane
        { pr: 983, head: 'h983', files: ['src/cl1.ts'], diffText: makeUnifiedDiff('src/cl1.ts', '1', '2'), judged: 'pass', security4: true },
        { pr: 984, head: 'h984', files: ['src/cl2.ts'], diffText: makeUnifiedDiff('src/cl2.ts', '1', '2'), judged: 'pass' },
        { pr: 985, head: 'h985', files: ['src/cl2.ts'], diffText: makeUnifiedDiff('src/cl2.ts', '3', '4'), judged: 'pass' },
      ],
      pCrossRetry,
      { statePath: crossLaneState },
    );
    expect(cCrossRetry.landed.some((l) => l.pr === 983 || l.pr === 984)).toBe(false);
    expect(resCrossRetry.events.filter((e) => e.kind === 'bundle-write-failed').length).toBeGreaterThanOrEqual(2);

    // 5. gitAssembleBundleCandidate refuses update-ref when target branch is checked out in current OR any secondary worktree
    const world = new GitWorld();
    worlds.push(world);
    const c1 = world.onBranch('pr-checkedout-branch', { 'src/cb.ts': 'export const cb = 1;\n' }, 'cb pr', 'origin/main');
    const baseMain = world.remoteHead('main');
    world.landRun(['fetch', 'origin']);
    world.landRun(['checkout', '-q', '-B', 'smart-merge-v2/checked-out-test', baseMain]);
    const coRefusal = gitAssembleBundleCandidate(world.landRun, {
      branch: 'smart-merge-v2/checked-out-test',
      baseMain,
      deltas: [{ pr: 991, head: c1, patchId: computeDeltaPatchId(world.authorRun(['show', '--format=', c1]).stdout) }],
      trailers: ['Source-PR: #991'],
    });
    expect(coRefusal.ok).toBe(false);
    if (!coRefusal.ok) expect(coRefusal.reason).toContain('checked-out');

    // Secondary linked worktree checking out another branch also blocks update-ref on that branch
    const linkedWtDir = join(tmpdir(), `smv2-linked-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    world.landRun(['worktree', 'add', '-b', 'smart-merge-v2/linked-wt-branch', linkedWtDir, baseMain]);
    try {
      const linkedRefusal = gitAssembleBundleCandidate(world.landRun, {
        branch: 'smart-merge-v2/linked-wt-branch',
        baseMain,
        deltas: [{ pr: 992, head: c1, patchId: computeDeltaPatchId(world.authorRun(['show', '--format=', c1]).stdout) }],
        trailers: ['Source-PR: #992'],
      });
      expect(linkedRefusal.ok).toBe(false);
      if (!linkedRefusal.ok) expect(linkedRefusal.reason).toContain('checked out in a worktree');
    } finally {
      world.landRun(['worktree', 'remove', '--force', linkedWtDir]);
      rmSync(linkedWtDir, { recursive: true, force: true });
    }
  });
});
