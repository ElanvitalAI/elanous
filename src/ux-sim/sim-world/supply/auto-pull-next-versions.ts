// SUPPLY-AUTO-PULL-NEXT-VERSIONS — pull P0/P1 yellow cells from next/next-next boards into a fleet batch when supply runs low.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { liveDeps, nodePlace, nodeVerify, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { supplyHome } from '../../../kit/supply-watermark/kpi.js';
import { selectGoalsAcrossBoards, type SupplyGoal } from '../../../kit/supply-watermark/index.js';
import { runSupplyWatermark } from '../../../kit/supply-watermark/live.js';
import type { SimWorldScenario } from '../types.js';

export interface SupplyCell {
  readonly id: string;
  readonly board: 'current' | 'next' | 'after-next';
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly landed: boolean;
  readonly openPr: boolean;
  readonly needsPerson: boolean;
}

export interface SupplyDispatch {
  readonly cellId: string;
  readonly board: SupplyCell['board'];
  readonly lane: string;
  readonly by: 'auto';
}

/** @deprecated Back-compat wrapper delegating to `selectGoalsAcrossBoards` for external imports. */
export function pullNextVersionCells(input: {
  readonly queueDepth: number;
  readonly emptyLanes: readonly string[];
  readonly cells: readonly SupplyCell[];
}): readonly SupplyDispatch[] {
  if (input.queueDepth >= 8 || input.emptyLanes.length === 0) return [];
  const boardOrder: readonly SupplyCell['board'][] = ['current', 'next', 'after-next'];
  const slices = boardOrder.map(board => ({
    version: board,
    items: input.cells
      .filter(c => c.board === board)
      .map((c): ChecklistItem => ({
        id: c.id,
        title: c.needsPerson ? 'needs_human' : c.id,
        priority: c.priority,
        status: c.landed ? 'green' : 'yellow',
        dataPointer: { paths: [`src/${c.id.toLowerCase()}.ts`] },
        doneCriterion: 'synthetic',
        updatedAt: '',
        updatedBy: 'BRD',
      })),
  }));
  const openIds = new Set(input.cells.filter(c => c.openPr).map(c => c.id));
  const selected = selectGoalsAcrossBoards(slices, [], id => openIds.has(id), input.emptyLanes.length);
  return selected.map((goal, index) => ({
    cellId: goal.cell,
    board: goal.version as SupplyCell['board'],
    lane: input.emptyLanes[index]!,
    by: 'auto',
  }));
}

const makeCell = (
  id: string,
  priority: 'P0' | 'P1' | 'P2',
  path: string,
  overrides: Partial<ChecklistItem> = {},
): ChecklistItem => ({
  id,
  title: id,
  priority,
  status: 'yellow',
  owner: 'BRD',
  dataPointer: { paths: [path] },
  doneCriterion: '합성 진입점 통과',
  updatedAt: '',
  updatedBy: 'BRD',
  ...overrides,
});

function setupUniverse(root: string, opts: { queue: number; activeBatches: number; green30m: number }) {
  const now = new Date('2026-12-09T00:00:00Z');
  const pipeline = join(root, loadPipelineCheckPolicy().run.stateDir);
  const train = join(root, 'land-graph', 'train');
  mkdirSync(pipeline, { recursive: true });
  mkdirSync(train, { recursive: true });
  writeFileSync(join(train, 'hq-lane.queue'), Array.from({ length: opts.queue }, (_, i) => `${i + 1}|sim\n`).join(''));
  const idle = { host: 'synthetic-idle', batches: 0, capsules: 0 };
  const hosts = opts.activeBatches > 0
    ? [idle, { host: 'synthetic-busy', batches: opts.activeBatches, capsules: 1, placed: true }]
    : [idle];
  writeFileSync(join(pipeline, 'last.json'), JSON.stringify({
    facts: {
      at: now.toISOString(),
      measures: { placed_batches: opts.activeBatches, pregate_waiting: 0, pregate_greens_30m: opts.green30m },
      idleHosts: [idle.host],
      hosts,
    },
  }));
  return now;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'auto-pull-next-versions',
    title: '큐 깊이 < 기준 · 빈 레인 → 다음 판 칸으로 배치가 사람 없이 발사됨',
    async run(ctx) {
      // Case 1: 0.4.9 exhausted, queue < 30 & empty lane -> pull 0.4.10 & 0.4.11 P0->P1 up to 20 goals, filtering open PR / landed / human / P2.
      const r1 = join(ctx.universeRoot, 'pull-next-and-next-next');
      const now1 = setupUniverse(r1, { queue: 5, activeBatches: 0, green30m: 12 });
      const b0410: ChecklistItem[] = [
        makeCell('PR-OPEN-CELL', 'P0', 'src/open-pr.ts'),
        makeCell('LANDED-CELL', 'P0', 'src/landed.ts', { status: 'green' }),
        makeCell('HUMAN-CELL', 'P0', 'src/human.ts', { title: '사람 필요 설계 결정' }),
        makeCell('P2-CELL', 'P2', 'src/p2.ts'),
        ...Array.from({ length: 12 }, (_, i) => makeCell(`NEXT-P0-${String(i + 1).padStart(2, '0')}`, 'P0', `src/n10-p0-${i + 1}.ts`)),
        ...Array.from({ length: 10 }, (_, i) => makeCell(`NEXT-P1-${String(i + 1).padStart(2, '0')}`, 'P1', `src/n10-p1-${i + 1}.ts`)),
      ];
      const b0411: ChecklistItem[] = [
        makeCell('NEXT2-P0-01', 'P0', 'src/n11-p0-1.ts'),
        makeCell('NEXT2-P1-01', 'P1', 'src/n11-p1-1.ts'),
      ];
      const boardMap: Record<string, ChecklistItem[]> = {
        '0.4.9': [makeCell('CURR-DONE', 'P0', 'src/curr.ts', { status: 'green' })],
        '0.4.10': b0410,
        '0.4.11': b0411,
      };
      let c1Launches = 0;
      let c1Signals = 0;
      let c1LaunchedCells: string[] = [];
      let c1LaunchedVersions: string[] = [];
      const unexpected = () => { throw new Error('unexpected port'); };
      const simPorts = (onLaunch: ConductorPorts['launch'], onMail: ConductorPorts['mail']): ConductorPorts => ({
        boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
        readBatch: () => null, pregateStart: unexpected, pregatePoll: unexpected, prView: () => null, prReady: unexpected,
        mail: onMail, openPrs: () => [],
        hosts: () => ['synthetic-idle'], preemptible: () => false,
        accountPin: () => ({ account: 'synthetic-account', why: 'synthetic brain' }),
        missionAvailable: () => ({ door: 'none', why: 'sim' }),
        resourceRoom: () => ({ cap: 20, left: 20, slots: 20, why: 'sim' }),
        launch: onLaunch,
      });
      const fleet1 = liveDeps({ input: { vars: { stateRoot: r1 } } });
      const conductor1 = () => ({
        ...fleet1,
        ports: simPorts((_host, _key, goals) => {
          c1Launches++;
          const ledgerGoals = readLedger(fleet1).goals;
          const allVerified = Object.values(ledgerGoals).filter(g => g.status === 'verified' || g.status === 'placed');
          if (goals.length > 0 && allVerified.length > 0) {
            c1LaunchedCells = allVerified.map(g => g.id);
            c1LaunchedVersions = [...new Set(allVerified.map(g => g.version))];
          }
          return { ok: true, detail: 'accepted' };
        }, () => { c1Signals++; return true; }),
      });
      const line1 = await runSupplyWatermark(r1, {
        now: () => now1,
        census: async () => ({ sourceErrors: [], kpi: { working: 0, byHost: {} } }),
        version: () => '0.4.9',
        boards: () => ['0.4.9', '0.4.10', '0.4.11'],
        openPrs: () => [{ number: 9001, title: 'feat: open PR (PR-OPEN-CELL)', body: '칸: PR-OPEN-CELL', state: 'OPEN' }],
        checklist: (v: string) => ({ items: boardMap[v] ?? [] }),
        pick: () => ({ host: 'synthetic-idle' }),
        brain: () => ({ ok: true as const }),
        conductor: conductor1,
      } as unknown as Parameters<typeof runSupplyWatermark>[1]);
      nodeVerify(conductor1());
      nodePlace(conductor1());

      // Case 2: queue >= 30, active batch = 1, empty lane available, green/30m = 5 (< 8) -> auto-pulls 0.4.10.
      const r2 = join(ctx.universeRoot, 'low-green-30m');
      const now2 = setupUniverse(r2, { queue: 35, activeBatches: 1, green30m: 5 });
      let c2Launches = 0;
      let c2Signals = 0;
      let c2Cells: string[] = [];
      const fleet2 = liveDeps({ input: { vars: { stateRoot: r2 } } });
      const conductor2 = () => ({
        ...fleet2,
        ports: simPorts((_host, _key, goals) => {
          c2Launches++;
          c2Cells = goals.map(g => g.id);
          return { ok: true, detail: 'accepted' };
        }, () => { c2Signals++; return true; }),
      });
      const line2 = await runSupplyWatermark(r2, {
        now: () => now2,
        census: async () => ({ sourceErrors: [], kpi: { working: 0, byHost: {} } }),
        version: () => '0.4.9',
        boards: () => ['0.4.9', '0.4.10', '0.4.11'],
        openPrs: () => [],
        checklist: (v: string) => ({
          items: v === '0.4.10' ? [makeCell('GREEN30-P0', 'P0', 'src/g30.ts')] : [],
        }),
        pick: () => ({ host: 'synthetic-idle' }),
        brain: () => ({ ok: true as const }),
        conductor: conductor2,
      } as unknown as Parameters<typeof runSupplyWatermark>[1]);
      nodeVerify(conductor2());
      nodePlace(conductor2());

      // Case 3: all 3 boards empty -> signals BRD once without launching.
      const r3 = join(ctx.universeRoot, 'all-exhausted');
      const now3 = setupUniverse(r3, { queue: 4, activeBatches: 0, green30m: 4 });
      let c3Launches = 0;
      let c3Signals = 0;
      const fleet3 = liveDeps({ input: { vars: { stateRoot: r3 } } });
      const line3 = await runSupplyWatermark(r3, {
        now: () => now3,
        census: async () => ({ sourceErrors: [], kpi: { working: 0, byHost: {} } }),
        version: () => '0.4.9',
        boards: () => ['0.4.9', '0.4.10', '0.4.11'],
        openPrs: () => [],
        checklist: () => ({ items: [] }),
        pick: () => ({ host: 'synthetic-idle' }),
        brain: () => ({ ok: true as const }),
        conductor: () => ({
          ...fleet3,
          ports: {
            ...fleet3.ports,
            hosts: () => ['synthetic-idle'],
            preemptible: () => false,
            accountPin: () => ({ account: 'synthetic-account', why: 'synthetic brain' }),
            readBatch: () => null,
            mail: () => { c3Signals++; return true; },
            launch: () => { c3Launches++; return { ok: true, detail: 'accepted' }; },
          },
        }),
      } as unknown as Parameters<typeof runSupplyWatermark>[1]);

      const observed = {
        case1Status: line1.includes(' · fired · ') ? 'fired' : 'other',
        case1Launches: c1Launches,
        case1Signals: c1Signals,
        case1Versions: c1LaunchedVersions,
        case1LaunchedCells: c1LaunchedCells,
        case2Status: line2.includes(' · fired · ') ? 'fired' : 'other',
        case2Launches: c2Launches,
        case2Signals: c2Signals,
        case2Cells: c2Cells,
        case3Status: line3.includes(' · exhausted · ') ? 'exhausted' : 'other',
        case3Launches: c3Launches,
        case3Signals: c3Signals,
      };
      const expected = {
        case1Status: 'fired',
        case1Launches: 1,
        case1Signals: 0,
        case1Versions: ['0.4.10', '0.4.11'],
        case1LaunchedCells: [
          'NEXT-P0-01', 'NEXT-P0-02', 'NEXT-P0-03', 'NEXT-P0-04', 'NEXT-P0-05', 'NEXT-P0-06',
          'NEXT-P0-07', 'NEXT-P0-08', 'NEXT-P0-09', 'NEXT-P0-10', 'NEXT-P0-11', 'NEXT-P0-12',
          'NEXT2-P0-01',
          'NEXT-P1-01', 'NEXT-P1-02', 'NEXT-P1-03', 'NEXT-P1-04', 'NEXT-P1-05', 'NEXT-P1-06', 'NEXT-P1-07',
        ],
        case2Status: 'fired',
        case2Launches: 1,
        case2Signals: 0,
        case2Cells: ['GREEN30-P0'],
        case3Status: 'exhausted',
        case3Launches: 0,
        case3Signals: 1,
      };
      ctx.recorder.event('supply.auto-pull-next-versions', observed);
      if (!isDeepStrictEqual(observed, expected)) {
        return { ok: false, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
      }
      return { ok: true };
    },
  },
];
