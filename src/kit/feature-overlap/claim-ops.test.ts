// FEATURE-OVERLAP-AT-CLAIM unit tests — all 4 overlap-weight operating levers + semantic conflict card KPI.
// Expected values are literals (rule 11); real checklist SQLite on a temp config dir for workNext integration.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../steward/space/work-next.js';
import { overlapTopologicalOrder } from '../../land-graph/lane-order.js';
import { landOrder, type PrInfo } from '../../land-graph/land-graph.js';
import { featureContext, type FeatureMapDeps } from '../feature-map/index.js';
import { parseLivenessPolicy } from '../pin-liveness/index.js';
import { buildOverlapMap, overlapPeersOf, parseOverlapPolicy, type FeatureNode } from './index.js';
import {
  areaKeyOf,
  assessClaimOverlap,
  earlyIntegrationPlan,
  hotAreaWip,
  loadOverlapOpsPolicy,
  parseOverlapOpsPolicy,
  semanticConflictCardKpi,
  topologicalLandOrder,
} from './claim-ops.js';

const POLICY_YAML = `schema: feature-overlap-policy/1
stage_weight: { claimed: 0.15, wip: 0.5, pr-opened: 0.7, ready: 0.9, landing-queue: 1 }
kind_weight: { concept: 0.3, file: 1, symbol: 1.5, conflict: 3 }
level_min: { weak: 0.005, medium: 0.2, strong: 2 }
notice_severity: P2
clash_severity: P1
notice_clock_min: 240
max_nodes: 200
merge_tree_pairs_max: 40
symbol_heads_max: 30
fetch_heads_max: 10
git_timeout_ms: 30000
ops:
  bundle_weight_min: 0.005
  hot_area_wip_limit: 2
  hot_area_score_factor: 0.35
  hot_area_depth: 2
  early_merge_weight_min: 0.2
  topo_min_weight: 0.2
  semantic_card_kpi_window_min: 60
hot_file_split:
  window_days: 7
  levels: [medium, strong]
  min_weight_sum: 1.5
  min_days: 3
  min_pairs: 2
  owner: TC
  priority: P2
  max_cells_per_tick: 2
`;

const POLICY = parseOverlapPolicy(POLICY_YAML);
const OPS = parseOverlapOpsPolicy(POLICY_YAML);
const LIVE = parseLivenessPolicy(`schema: pin-liveness-policy/1
kinds:
  overlap.claimed:       { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.wip:           { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.pr-opened:     { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.ready:         { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.landing-queue: { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
`);

const T = Date.parse('2026-12-01T02:00:00Z');
const V = '9.9.8';
const dirs: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempBoard(): void {
  const d = mkdtempSync(join(tmpdir(), 'overlap-claim-'));
  dirs.push(d);
  setElanousConfigDir(d);
}

const prNode = (n: number, stage: FeatureNode['stage'], files: string[], o: Partial<FeatureNode> = {}): FeatureNode => ({
  id: `pr:${n}`,
  stage,
  pr: n,
  head: `head-${n}`,
  files,
  writer: `WK-${n % 10}`,
  evidence: [{ source: 'push', atMs: T }],
  ...o,
});

describe('FEATURE-OVERLAP-AT-CLAIM policy', () => {
  test('shipped policy.yaml parses ops section; malformed/missing ops throws fail-closed', () => {
    const shipped = loadOverlapOpsPolicy();
    expect(shipped.bundleWeightMin).toBeGreaterThan(0);
    expect(shipped.hotAreaWipLimit).toBeGreaterThanOrEqual(1);
    expect(shipped.hotAreaScoreFactor).toBeGreaterThan(0);
    expect(shipped.hotAreaScoreFactor).toBeLessThan(1);
    expect(() => parseOverlapOpsPolicy('schema: feature-overlap-policy/1\n')).toThrow(/ops mapping/);
    expect(() => parseOverlapOpsPolicy(`${POLICY_YAML.replace('hot_area_score_factor: 0.35', 'hot_area_score_factor: 1.0')}`)).toThrow(/strictly < 1/);
  });
});

describe('lever 1: claim-time bundling and predecessor gating (reusing featureContext)', () => {
  test('same concept/file in progress on another hand -> predecessor; same hand -> bundle with featureContext', () => {
    const map = buildOverlapMap([
      prNode(101, 'wip', ['src/kit/router.ts'], {
        cell: 'FEAT-A',
        seat: 'WK-1',
        writer: 'WK-1',
        concepts: ['cell:FEAT-A', 'decision:D-42', 'doc:docs/spec/router.md'],
        doneWhen: 'router dispatches v2',
      }),
    ], POLICY, LIVE, T);

    const fmDeps: FeatureMapDeps = {
      openPrs: () => [{ number: 101, body: '칸: FEAT-A\nImplements router v2', title: 'feat(router): v2', author: 'h1', files: ['src/kit/router.ts'], head: 'head-101' }],
      cell: (id) => (id === 'FEAT-A' ? { title: 'Router v2', doneWhen: 'router dispatches v2', owner: 'WK-1', refs: ['docs/spec/router.md', 'D-42'] } : null),
      stage: () => 'pr-opened',
    };
    const ctxOf = (pr: number) => featureContext(pr, fmDeps, overlapPeersOf(map, pr));

    // Another hand (WK-2) tries to claim a cell sharing concept D-42 -> gated as predecessor.
    const otherHand = assessClaimOverlap({
      cell: { id: 'FEAT-B', title: 'Router fallback per D-42', doneCriterion: 'fallback matches docs/spec/router.md' },
      seat: 'WK-2',
      map,
      policy: POLICY,
      ops: OPS,
      featureContextOf: ctxOf,
    });
    expect(otherHand.decision).toBe('predecessor');
    expect(otherHand.match?.peerId).toBe('pr:101');
    expect(otherHand.match?.peerSeat).toBe('WK-1');
    expect(otherHand.match?.featureContextBlock).toContain('FEAT-A');

    // Same hand (WK-1) claims FEAT-B -> bundled onto the same hand.
    const sameHand = assessClaimOverlap({
      cell: { id: 'FEAT-B', title: 'Router fallback per D-42', doneCriterion: 'fallback matches docs/spec/router.md' },
      seat: 'WK-1',
      map,
      policy: POLICY,
      ops: OPS,
      featureContextOf: ctxOf,
    });
    expect(sameHand.decision).toBe('bundle');
    expect(sameHand.match?.peerId).toBe('pr:101');
    expect(sameHand.pullScoreFactor).toBe(1);
  });

  test('workNext skips predecessor-gated cells for other hand and bundles for same hand', () => {
    tempBoard();
    addItem(V, { id: 'FEAT-B', title: 'Shared router D-42', priority: 'P0', doneCriterion: 'router D-42 green' });
    addItem(V, { id: 'DISJOINT-C', title: 'Disjoint billing cleanup', priority: 'P2', doneCriterion: 'billing src/billing/a.ts green' });

    const map = buildOverlapMap([
      {
        id: 'cell:FEAT-A',
        stage: 'wip',
        cell: 'FEAT-A',
        seat: 'WK-1',
        writer: 'WK-1',
        files: ['src/kit/router.ts'],
        concepts: ['cell:FEAT-A', 'decision:D-42'],
        doneWhen: 'router D-42',
        evidence: [{ source: 'diff-change', atMs: T }],
      },
    ], POLICY, LIVE, T);

    const rows: Record<string, unknown>[] = [];
    const baseDeps = (): WorkNextDeps => ({
      now: () => T,
      version: V,
      cells: () => listChecklist(V).items as readonly BoardCell[],
      scopeOf: () => 'TC',
      lastActiveMs: () => T,
      swap: (id, input) => swapOwnerIf(V, id, input),
      record: (row) => { rows.push(row); },
      overlapAtClaim: (seat, cell) => assessClaimOverlap({ cell, seat, map, policy: POLICY, ops: OPS }),
    });

    // WK-2 cannot take P0 FEAT-B (predecessor gated behind WK-1's FEAT-A), so WK-2 gets P2 DISJOINT-C instead.
    const rOther = workNext('WK-2', baseDeps());
    expect(rOther.code).toBe(0);
    expect(rOther.code === 0 && rOther.cell.id).toBe('DISJOINT-C');
    expect((rows.at(-1)?.skipped as Record<string, unknown>)?.['overlap-predecessor']).toBeDefined();

    // WK-1 (owner of FEAT-A) claims FEAT-B -> bundled!
    const rSame = workNext('WK-1', baseDeps());
    expect(rSame.code).toBe(0);
    expect(rSame.code === 0 && rSame.cell.id).toBe('FEAT-B');
    expect((rows.at(-1)?.overlap as Record<string, unknown>)?.decision).toBe('bundle');
  });
});

describe('lever 2: hot-area WIP limit lowers pull score ("finish before starting")', () => {
  test('area exceeding hot_area_wip_limit gets pullScoreFactor < 1 and loses to uncongested area in workNext', () => {
    expect(areaKeyOf('src/kit/router.ts', 2)).toBe('src/kit');
    expect(areaKeyOf('docs/guide.md', 2)).toBeNull();

    const map = buildOverlapMap([
      prNode(201, 'pr-opened', ['src/kit/a.ts'], { writer: 'WK-1' }),
      prNode(202, 'wip', ['src/kit/b.ts'], { writer: 'WK-2' }),
    ], POLICY, LIVE, T);

    const wip = hotAreaWip(map, OPS);
    expect(wip.get('src/kit')).toMatchObject({ activeCount: 2, limit: 2, overLimit: true });

    tempBoard();
    addItem(V, { id: 'HOT-NEW', title: 'Add src/kit/c.ts helper', priority: 'P0', doneCriterion: 'src/kit/c.ts passes' });
    addItem(V, { id: 'COOL-NEW', title: 'Add src/billing/z.ts helper', priority: 'P1', doneCriterion: 'src/billing/z.ts passes' });

    const r = workNext('WK-3', {
      now: () => T,
      version: V,
      cells: () => listChecklist(V).items as readonly BoardCell[],
      scopeOf: () => 'TC',
      lastActiveMs: () => T,
      swap: (id, input) => swapOwnerIf(V, id, input),
      overlapAtClaim: (seat, cell) => assessClaimOverlap({ cell, seat, map, policy: POLICY, ops: OPS }),
    });
    expect(r.code).toBe(0);
    // Even though HOT-NEW is P0, src/kit hit WIP limit 2/2 -> demoted below COOL-NEW.
    expect(r.code === 0 && r.cell.id).toBe('COOL-NEW');
  });
});

describe('lever 3: early integration on push for medium-to-strong pairs', () => {
  test('triggers immediate smart-merge refresh for medium/strong pairs and dedupes synced heads', () => {
    const map = buildOverlapMap([
      prNode(301, 'ready', ['src/kit/x.ts']),
      prNode(302, 'pr-opened', ['src/kit/x.ts']),
      prNode(303, 'claimed', ['src/kit/y.ts']),
      prNode(304, 'claimed', ['src/kit/y.ts']),
    ], POLICY, LIVE, T);

    const triggers = earlyIntegrationPlan(map, OPS);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]).toMatchObject({ leadPr: 301, trailingPr: 302, level: 'medium' });

    // Once synced on (head-302@head-301), no duplicate trigger until a new push changes either head.
    const synced = new Map<number, string>([[302, triggers[0]!.pairKey]]);
    expect(earlyIntegrationPlan(map, OPS, synced)).toEqual([]);

    // Trailing PR pushes a new head -> immediately triggers early integration again.
    const pushedMap = buildOverlapMap([
      prNode(301, 'ready', ['src/kit/x.ts']),
      prNode(302, 'pr-opened', ['src/kit/x.ts'], { head: 'head-302-v2' }),
    ], POLICY, LIVE, T);
    const reTriggered = earlyIntegrationPlan(pushedMap, OPS, synced);
    expect(reTriggered).toHaveLength(1);
    expect(reTriggered[0]!.trailingHead).toBe('head-302-v2');
  });
});

describe('lever 4: overlap-graph topological landing order', () => {
  test('hub PR reducing the most remaining overlap conflicts lands first, respecting strong serialize order', () => {
    // PR 402 overlaps with BOTH 401 and 403 (total weight 2x); 401 and 403 do not overlap each other.
    // Landing 402 first eliminates ALL remaining overlaps in one step!
    const map = buildOverlapMap([
      prNode(401, 'ready', ['src/kit/a.ts']),
      prNode(402, 'ready', ['src/kit/a.ts', 'src/kit/b.ts']),
      prNode(403, 'ready', ['src/kit/b.ts']),
      prNode(404, 'ready', ['src/other/z.ts']),
    ], POLICY, LIVE, T);

    const topo = topologicalLandOrder([{ number: 401 }, { number: 402 }, { number: 403 }, { number: 404 }], map, OPS);
    expect(topo.order.map((p) => p.number)).toEqual([402, 401, 403, 404]);
    expect(topo.reductions[0]!.pr).toBe(402);
    expect(topo.reductions[0]!.remainingWeight).toBe(0);

    // Works seamlessly as a lane-order OrderFn wrapper over landOrder.
    const pr = (number: number, files: string[]): PrInfo => ({ number, head: `h${number}`, base: 'main', draft: false, state: 'OPEN', title: `#${number}`, author: 'h', files });
    const ordered = overlapTopologicalOrder(landOrder, map, OPS)(
      [pr(401, ['src/kit/a.ts']), pr(402, ['src/kit/a.ts', 'src/kit/b.ts']), pr(403, ['src/kit/b.ts']), pr(404, ['src/other/z.ts'])],
      [],
      T,
    );
    expect(ordered.map((p) => p.number)).toEqual([402, 401, 403, 404]);
  });
});

describe('KPI: semantic conflict card count', () => {
  test('counts open/recent clash cards plus recent smart-merge semantic-conflict rows within window', () => {
    const kpi = semanticConflictCardKpi({
      cases: [
        { id: 'clash:pr:1|pr:2', state: 'open', openedAt: new Date(T - 10 * 60_000).toISOString() },
        { id: 'strong:pr:3|pr:4', state: 'open', openedAt: new Date(T - 5 * 60_000).toISOString() },
        { id: 'clash:pr:5|pr:6', state: 'resolved', updatedAt: new Date(T - 180 * 60_000).toISOString() },
      ],
      landRows: [
        { at: new Date(T - 15 * 60_000).toISOString(), pr: 12, head: 'abcdef123456', event: 'smart-merge', result: 'semantic-conflict' },
        { at: new Date(T - 12 * 60_000).toISOString(), pr: 13, head: '123456abcdef', event: 'smart-merge', result: 'auto-merged' },
        { at: new Date(T - 120 * 60_000).toISOString(), pr: 14, head: 'oldhead12345', event: 'smart-merge', result: 'semantic-conflict' },
      ],
      nowMs: T,
      ops: OPS,
    });
    expect(kpi.count).toBe(2);
    expect(kpi.openClashCards).toBe(1);
    expect(kpi.recentSemanticConflicts).toBe(1);
    expect(kpi.line).toContain('semantic_conflict_cards 2');
  });
});
