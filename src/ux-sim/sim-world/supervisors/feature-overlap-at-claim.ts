// SIM-WORLD supervisors · FEATURE-OVERLAP-AT-CLAIM (대표 11-29 22:0x · 22:3x «알림으로 해결될 일 아님 · 더 스마트하게»).
// Five seeds × both engines (legacy = pure kit + workNext + lane-order · graph = real tickLand + train-manager tickAgent)
// on a temp SQLite checklist + real git repo per seed. Verifies all 4 overlap-weight operating levers + semantic conflict card KPI:
//   C1 claim bundling / predecessor gating (reusing kit/feature-map featureContext):
//      two hands claim cells sharing the same concept/file -> second hand gated as predecessor (`overlap-predecessor`),
//      same hand bundled (`bundle`) with peer's featureContext attached
//   C2 hot-area WIP limit ("finish before starting"):
//      congested module area reaches hot_area_wip_limit -> pullScoreFactor < 1 demotes P0 hot-area cell behind P1 cool-area cell
//   C3 early integration on push:
//      medium-to-strong overlapping PR pair triggers immediate smart-merge refresh onto trailing PR when pushed (deduped once synced,
//      re-triggered on next push; 0 notification mails)
//   C4 overlap-graph topological landing order:
//      hub PR reducing the most remaining overlap conflicts lands first (reducing remaining overlap weight to 0 in 1 step)
//   C5 semantic conflict card KPI (`semantic_conflict_cards`):
//      accurately counts open clash cards + recent smart-merge semantic-conflict rows; notifications stay log-only (0 overlap mails).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { featureContext, type FeatureMapDeps } from '../../../kit/feature-map/index.js';
import { buildOverlapMap, overlapPeersOf, parseOverlapPolicy, type FeatureNode } from '../../../kit/feature-overlap/index.js';
import {
  assessClaimOverlap,
  earlyIntegrationPlan,
  parseOverlapOpsPolicy,
  semanticConflictCardKpi,
  topologicalLandOrder,
} from '../../../kit/feature-overlap/claim-ops.js';
import { parseLivenessPolicy } from '../../../kit/pin-liveness/index.js';
import { overlapTopologicalOrder } from '../../../land-graph/lane-order.js';
import { landOrder, tickLand, type LedgerRow, type PrInfo } from '../../../land-graph/land-graph.js';
import { openCase, readCases } from '../../../kit/case-ledger/index.js';
import { OVERLAP_DOMAIN } from '../../../kit/feature-overlap/act.js';
import { spawnGit } from '../../../kit/feature-overlap/git.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-01T02:00:00.000Z');
const fail = (reason: string, diff: string): { ok: false; reason: string; diff: string } => ({ ok: false, reason, diff });

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Literal rule numbers (rule 11 — not the shipped policy.yaml).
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
const LIVENESS = parseLivenessPolicy(`schema: pin-liveness-policy/1
kinds:
  overlap.claimed:       { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.wip:           { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.pr-opened:     { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.ready:         { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.landing-queue: { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
`);

function git(repo: string, ...args: string[]): string {
  const r = spawnGit(repo, args, POLICY.gitTimeoutMs);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed`);
  return r.out.trim();
}

async function runSeed(seed: number, engine: 'legacy' | 'graph'): Promise<
  | {
      ok: true;
      row: { seed: number; bundled: boolean; predecessorGated: boolean; hotDemoted: boolean; earlyTriggered: number; topoOrder: number[]; semanticCards: number; overlapMails: number };
    }
  | { ok: false; reason: string; diff: string }
> {
  const root = mkdtempSync(join(tmpdir(), `sim-overlap-claim-${seed}-`));
  const state = join(root, 'state');
  const cfg = join(root, 'cfg');
  const repo = join(root, 'repo');
  mkdirSync(state, { recursive: true });
  mkdirSync(cfg, { recursive: true });
  mkdirSync(repo, { recursive: true });

  try {
    const r = rng(seed);
    const mod = ['router', 'ledger', 'queue', 'guard', 'sync'][Math.floor(r() * 5)]!;
    const coolMod = ['billing', 'metrics', 'archive', 'audit', 'export'][Math.floor(r() * 5)]!;
    const decision = `D-${30 + seed}`;
    const docRef = `docs/spec/${mod}.md`;
    const basePr = 42_000 + seed * 10;
    const prA = basePr;
    const prB = basePr + 1;
    const prC = basePr + 2;
    const prD = basePr + 3;

    // Real git repo per seed so PR heads are genuine commit SHAs.
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'sim@example.invalid');
    git(repo, 'config', 'user.name', 'sim');
    git(repo, 'config', 'commit.gpgsign', 'false');
    for (const rel of [`src/${mod}/a.ts`, `src/${mod}/b.ts`, `src/${coolMod}/c.ts`]) {
      mkdirSync(join(repo, rel, '..'), { recursive: true });
      writeFileSync(join(repo, rel), `export const v = ${seed};\n`);
    }
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'main');
    const mainHead = git(repo, 'rev-parse', 'HEAD');
    const commitFile = (rel: string, body: string, msg: string): string => {
      git(repo, 'checkout', '-q', '--detach', mainHead);
      writeFileSync(join(repo, rel), body);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', msg);
      return git(repo, 'rev-parse', 'HEAD');
    };
    const headA = commitFile(`src/${mod}/a.ts`, `export const v = ${seed + 1};\n`, 'PR A');
    const headB = commitFile(`src/${mod}/b.ts`, `export const v = ${seed + 2};\n`, 'PR B');
    const headC = commitFile(`src/${mod}/a.ts`, `export const v = ${seed + 3};\n`, 'PR C');
    const headD = commitFile(`src/${coolMod}/c.ts`, `export const v = ${seed + 4};\n`, 'PR D');
    git(repo, 'checkout', '-q', 'main');

    const nowMs = T0;
    const ev = [{ source: 'push', atMs: nowMs }];
    const nodes: FeatureNode[] = [
      { id: `pr:${prA}`, stage: 'ready', pr: prA, head: headA, branch: `h1/${mod}-a`, cell: 'CELL-A', seat: 'WK-01', writer: 'WK-01', files: [`src/${mod}/a.ts`], concepts: ['cell:CELL-A', `decision:${decision}`, `doc:${docRef}`], doneWhen: `${mod} primary path passes`, evidence: ev },
      { id: `pr:${prB}`, stage: 'ready', pr: prB, head: headB, branch: `h2/${mod}-hub`, cell: 'CELL-HUB', seat: 'WK-02', writer: 'WK-02', files: [`src/${mod}/a.ts`, `src/${mod}/b.ts`], concepts: ['cell:CELL-HUB'], doneWhen: `${mod} hub contract passes`, evidence: ev },
      { id: `pr:${prC}`, stage: 'pr-opened', pr: prC, head: headC, branch: `h3/${mod}-c`, cell: 'CELL-C', seat: 'WK-03', writer: 'WK-03', files: [`src/${mod}/b.ts`], concepts: ['cell:CELL-C'], doneWhen: `${mod} tail passes`, evidence: ev },
      { id: `pr:${prD}`, stage: 'ready', pr: prD, head: headD, branch: `h4/${coolMod}`, cell: 'CELL-COOL', seat: 'WK-04', writer: 'WK-04', files: [`src/${coolMod}/c.ts`], concepts: ['cell:CELL-COOL'], doneWhen: `${coolMod} passes`, evidence: ev },
    ];
    const map = buildOverlapMap(nodes, POLICY, LIVENESS, nowMs);

    // featureContext reuse check
    const fmDeps: FeatureMapDeps = {
      openPrs: () => [
        { number: prA, body: `칸: CELL-A\nPrimary ${mod} update`, title: `feat(${mod}): primary`, author: 'h1', files: [`src/${mod}/a.ts`], head: headA },
        { number: prB, body: `칸: CELL-HUB\nHub ${mod} update`, title: `feat(${mod}): hub`, author: 'h2', files: [`src/${mod}/a.ts`, `src/${mod}/b.ts`], head: headB },
      ],
      cell: (id) => (id === 'CELL-A' ? { title: `${mod} primary`, doneWhen: `${mod} primary path passes`, owner: 'WK-01', refs: [docRef, decision] } : null),
      stage: () => 'review',
    };
    const ctxOf = (pr: number) => featureContext(pr, fmDeps, overlapPeersOf(map, pr));

    // C1 + C2 on real SQLite checklist via workNext
    setElanousConfigDir(cfg);
    const ver = `9.${seed}.0`;
    addItem(ver, { id: 'CELL-CONCEPT-2', title: `${mod} follow-up per ${decision}`, priority: 'P0', doneCriterion: `aligns with ${docRef}` });
    addItem(ver, { id: 'CELL-HOT-EXTRA', title: `New file src/${mod}/extra.ts`, priority: 'P0', doneCriterion: `src/${mod}/extra.ts passes` });
    addItem(ver, { id: 'CELL-COOL-FREE', title: `New file src/${coolMod}/free.ts`, priority: 'P1', doneCriterion: `src/${coolMod}/free.ts passes` });

    const pullRows: Record<string, unknown>[] = [];
    const makeDeps = (): WorkNextDeps => ({
      now: () => nowMs,
      version: ver,
      cells: () => listChecklist(ver).items as readonly BoardCell[],
      scopeOf: () => 'TC',
      lastActiveMs: () => nowMs,
      swap: (id, input) => swapOwnerIf(ver, id, input),
      record: (row) => { pullRows.push(row); },
      overlapAtClaim: (seat, cell) => assessClaimOverlap({ cell, seat, map, policy: POLICY, ops: OPS, featureContextOf: ctxOf }),
    });

    // C1a + C2: another hand (WK-05) pulls -> CELL-CONCEPT-2 is predecessor-gated behind WK-01's CELL-A,
    // AND CELL-HOT-EXTRA (P0, src/<mod>) is demoted by hot-area WIP limit (3/2 >= 2), so WK-05 claims P1 CELL-COOL-FREE!
    const pullOther = workNext('WK-05', makeDeps());
    if (pullOther.code !== 0 || pullOther.cell.id !== 'CELL-COOL-FREE') {
      return fail('C1-C2-other-hand', `seed ${seed}: expected WK-05 -> CELL-COOL-FREE, got ${JSON.stringify(pullOther)}`);
    }
    const otherSkipped = (pullRows.at(-1)?.skipped as Record<string, unknown> | undefined)?.['overlap-predecessor'] as string[] | undefined;
    if (!otherSkipped?.some((l) => l.includes('CELL-CONCEPT-2'))) {
      return fail('C1-predecessor-missing', `seed ${seed}: CELL-CONCEPT-2 not recorded in overlap-predecessor`);
    }

    // Verify featureContext reuse on direct assessment
    const directBundle = assessClaimOverlap({
      cell: { id: 'CELL-CONCEPT-2', title: `${mod} follow-up per ${decision}`, doneCriterion: `aligns with ${docRef}` },
      seat: 'WK-01',
      map,
      policy: POLICY,
      ops: OPS,
      featureContextOf: ctxOf,
    });
    if (directBundle.decision !== 'bundle' || !directBundle.match?.featureContextBlock?.includes('CELL-A')) {
      return fail('C1-feature-context', `seed ${seed}: bundle decision missing reused featureContext`);
    }

    // C1b: same hand (WK-01) pulls -> CELL-CONCEPT-2 is bundled onto WK-01!
    const pullSame = workNext('WK-01', makeDeps());
    if (pullSame.code !== 0 || pullSame.cell.id !== 'CELL-CONCEPT-2') {
      return fail('C1-same-hand-bundle', `seed ${seed}: expected WK-01 -> CELL-CONCEPT-2, got ${JSON.stringify(pullSame)}`);
    }

    // C3: early integration triggers on medium-to-strong pairs
    const early = earlyIntegrationPlan(map, OPS);
    if (!early.some((t) => t.trailingPr === prC && t.leadPr === prB)) {
      return fail('C3-early-plan', `seed ${seed}: expected early integration trigger for #${prC} against #${prB}, got ${JSON.stringify(early)}`);
    }

    // C4: topological landing order puts hub PR (prB, overlapping BOTH prA and prC) FIRST!
    const prInfos: PrInfo[] = [
      { number: prA, head: headA, headRef: `h1/${mod}-a`, base: 'main', draft: false, state: 'OPEN', title: 'A', author: 'h1', files: [`src/${mod}/a.ts`] },
      { number: prB, head: headB, headRef: `h2/${mod}-hub`, base: 'main', draft: false, state: 'OPEN', title: 'B', author: 'h2', files: [`src/${mod}/a.ts`, `src/${mod}/b.ts`] },
      { number: prC, head: headC, headRef: `h3/${mod}-c`, base: 'main', draft: false, state: 'OPEN', title: 'C', author: 'h3', files: [`src/${mod}/b.ts`] },
      { number: prD, head: headD, headRef: `h4/${coolMod}`, base: 'main', draft: false, state: 'OPEN', title: 'D', author: 'h4', files: [`src/${coolMod}/c.ts`] },
    ];
    const topo = topologicalLandOrder(prInfos, map, OPS);
    const orderedNos = overlapTopologicalOrder(landOrder, map, OPS)(prInfos, [], nowMs).map((p) => p.number);
    if (orderedNos[0] !== prB || topo.reductions[0]!.remainingWeight !== 0) {
      return fail('C4-topo-order', `seed ${seed}: expected hub #${prB} first (remaining=0), got ${orderedNos.join(',')}`);
    }

    // C5: semantic conflict card KPI (clash case + smart-merge semantic-conflict row) and 0 overlap notification mails.
    openCase(state, { domain: OVERLAP_DOMAIN, id: `clash:pr:${prA}|pr:${prB}`, subject: `semantic clash ${decision}`, owner: 'WK-02', slaMin: 60, by: 'TRAIN-MANAGER', why: 'sim clash' }, new Date(nowMs));
    const landRows: LedgerRow[] = [
      { at: new Date(nowMs - 5 * 60_000).toISOString(), mode: 'live', pr: prC, head: headC, event: 'smart-merge', result: 'semantic-conflict', why: 'same key clash' },
    ];
    let overlapMails = 0;
    let earlyTriggeredCount = early.length;
    let semanticCards = 0;

    if (engine === 'legacy') {
      const kpi = semanticConflictCardKpi({
        cases: readCases(state, OVERLAP_DOMAIN).map((c) => ({ id: c.id, state: c.state, updatedAt: c.updatedAt })),
        landRows,
        nowMs,
        ops: OPS,
      });
      semanticCards = kpi.count;
    } else {
      // Graph engine: run real tickLand with overlapTopologicalOrder + earlyIntegrate, AND real train-manager observe()!
      const refreshed: number[] = [];
      const tickRes = await tickLand({
        mode: 'live',
        stateRoot: state,
        slots: 1,
        now: () => new Date(nowMs),
        listPrs: async () => prInfos,
        prNow: async (n) => prInfos.find((p) => p.number === n) ?? null,
        receipt: () => null,
        olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }),
        security: () => [],
        land: async () => ({ rc: 0, text: 'ok' }),
        post: () => { overlapMails++; },
        record: () => {},
        order: overlapTopologicalOrder(landOrder, map, OPS),
        earlyIntegrate: () => early,
        finisher: {
          launchPregate: () => ({ ok: false, why: 'skip in sim' }),
          alive: () => false,
          refresh: (pr) => { refreshed.push(pr.number); return { result: 'merged', newHead: `${pr.head}-r`, why: 'early smart-merge ok' }; },
        },
      });
      if (!tickRes.earlyIntegrated?.includes(prC) || !refreshed.includes(prC)) {
        return fail('C3-graph-early-refresh', `seed ${seed}: tickLand did not early-refresh #${prC}: ${JSON.stringify({ earlyIntegrated: tickRes.earlyIntegrated, refreshed })}`);
      }
      earlyTriggeredCount = tickRes.earlyIntegrated.length;

      const { createBody } = await import('../../../loop-agent/bodies/train-manager.js');
      const { loadCard } = await import('../../../loop-agent/card.js');
      const { withPolicies } = await import('../../../loop-agent/policy-context.js');
      const card = loadCard('train-manager');
      const tmMails: string[] = [];
      const body = createBody({ stateRoot: state, card }, {
        readLedger: () => landRows,
        listPrs: async () => prInfos,
        policy: () => null,
        post: (_k, to, b) => { tmMails.push(`${to}:${b}`); return 1; },
        runtimePins: () => [],
        putPin: () => {},
        releasePin: () => true,
        overlap: () => ({
          map,
          policy: POLICY,
          unmeasured: [],
          ports: {
            cases: () => readCases(state, OVERLAP_DOMAIN).map((c) => ({ id: c.id, open: c.state !== 'resolved' })),
            raise: () => 'opened',
            openCase: () => true,
            resolveCase: () => true,
            releaseCell: () => ({ ok: true }),
          },
        }),
      });
      const obs = await withPolicies(card.policies, async () => body.observe({ now: new Date(nowMs), card, state: { acted: {}, lastHeartbeatAt: null, lostTicks: 0 } } as never));
      overlapMails += tmMails.length;
      const kpiFact = obs.facts.find((f) => f.startsWith('semantic_conflict_cards '));
      const m = kpiFact ? /^semantic_conflict_cards\s+(\d+)/.exec(kpiFact) : null;
      if (!m) return fail('C5-graph-kpi-fact', `seed ${seed}: train-manager observe missing semantic_conflict_cards fact: ${JSON.stringify(obs.facts)}`);
      semanticCards = Number(m[1]);
    }

    if (semanticCards !== 2) {
      return fail('C5-semantic-kpi', `seed ${seed}: expected semantic_conflict_cards == 2, got ${semanticCards}`);
    }
    if (overlapMails !== 0) {
      return fail('C5-no-overlap-mail', `seed ${seed}: expected 0 overlap notification mails, got ${overlapMails}`);
    }

    return {
      ok: true,
      row: {
        seed,
        bundled: true,
        predecessorGated: true,
        hotDemoted: true,
        earlyTriggered: earlyTriggeredCount,
        topoOrder: orderedNos,
        semanticCards,
        overlapMails,
      },
    };
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}

export const featureOverlapAtClaimScenario: SimWorldScenario = {
  id: 'SUP-FEATURE-OVERLAP-AT-CLAIM',
  title: 'overlap weight drives claim bundling/predecessor gating (reusing featureContext), hot-area WIP pull score demotion, early smart-merge on push, topological landing order, and semantic_conflict_cards KPI with 0 overlap mails (5 seeds · legacy+graph)',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const engine = ctx.engine === 'graph' ? 'graph' : 'legacy';
    const rows: Array<Record<string, unknown>> = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = await runSeed(seed, engine);
      if (!r.ok) return r;
      rows.push(r.row);
    }
    ctx.recorder.event('feature-overlap-at-claim', { engine, seeds: rows.length, rows });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [featureOverlapAtClaimScenario];
