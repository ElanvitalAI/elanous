// STALE-REROLL-1 — Real-entrypoint RED baseline probe for stale orphan PRs (SMART-RECEIPT §4.6 L6(b)).
// Exercises real `tickLand` (`src/land-graph/land-graph.ts`), `loadConflictRoutePolicy`, `loadRepairCellPolicy`,
// and `simCli` against isolated temp directories without altering production code.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLOSE_PROPOSAL_ACTION, loadConflictRoutePolicy } from '../../../land-graph/conflict-route.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import { appendRepairRow, smartMergeEngineHash } from '../../../kit/smart-merge/repair-lane.js';
import { simCli } from '../../in-process-cli.js';

const NOW_ISO = '2026-12-09T12:00:00Z';
const NOW_MS = Date.parse(NOW_ISO);

const hexHead = (pr: number, ch = 'a') => `${String(pr).padStart(6, '0')}${ch.repeat(34)}`;

const makeMergeMainRed = (pr: number, head: string): Receipt => ({
  dir: `/tmp/r/${pr}-${head.slice(0, 12)}-msb1`,
  head,
  host: 'msb1',
  focused: [`src/f${pr}.test.ts`],
  rawDir: '',
  focusedExit: null,
  red: {
    failed: [{ name: 'merge-main', exit: 1 }],
    failure: 'MAIN_MERGE_CONFLICT',
  },
});

const makePr = (pr: number, overrides: Partial<PrInfo>): PrInfo => ({
  number: pr,
  head: hexHead(pr),
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: `pr ${pr}`,
  author: 'HAND-DEAD-01',
  files: [`src/f${pr}a.ts`, `src/f${pr}b.ts`],
  headRef: `b-${pr}`,
  createdAt: '2026-11-10T00:00:00Z',
  ...overrides,
});

test(
  'STALE-REROLL-1 records origin/main RED baseline on real tickLand entrypoint without reroll selection',
  async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'stale-reroll-baseline-'));
    const orgFile = join(stateRoot, 'federation.yaml');
    writeFileSync(orgFile, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const conflictPolicy = loadConflictRoutePolicy();
    const repairPolicy = loadRepairCellPolicy();
    expect(conflictPolicy).not.toBeNull();

    const orphanStalePr = makePr(40974, {
      createdAt: '2026-11-10T00:00:00Z',
      author: '',
      files: ['src/loops/a.ts', 'src/loops/b.ts', 'src/loops/c.ts'],
    });
    const youngControlPr = makePr(44810, {
      createdAt: '2026-12-08T12:00:00Z',
      author: 'HAND-ACTIVE-01',
      files: ['src/ui/a.ts', 'src/ui/b.ts'],
    });
    const prs = [orphanStalePr, youngControlPr];

    const engineHash = smartMergeEngineHash();
    appendRepairRow(stateRoot, {
      at: '2026-12-09T11:30:00Z',
      pr: orphanStalePr.number,
      head: orphanStalePr.head,
      result: 'rework',
      why: '820 behind main · normal · own-file hunks left: src/loops/a.ts, src/loops/b.ts, src/loops/c.ts',
      engineHash,
    });
    appendRepairRow(stateRoot, {
      at: '2026-12-09T11:30:00Z',
      pr: youngControlPr.number,
      head: youngControlPr.head,
      result: 'rework',
      why: '12 behind main · normal · own-file hunks left: src/ui/a.ts, src/ui/b.ts',
      engineHash,
    });

    const cells: Array<{ id: string; body: string }> = [];
    const mail: Array<{ to: string; body: string }> = [];
    const deps: LandDeps = {
      now: () => new Date(NOW_MS),
      stateRoot,
      mode: 'live',
      slots: 1,
      org: { path: orgFile },
      conflictRoute: conflictPolicy,
      listPrs: async () => prs.map((p) => ({ ...p })),
      prNow: async (n) => ({ ...prs.find((p) => p.number === n)! }),
      receipt: (n, h) => makeMergeMainRed(n, h),
      olderReceiptHead: () => null,
      focused: () => 'unreadable',
      security: () => [],
      land: async () => {
        throw new Error('no land in stale-reroll baseline');
      },
      post: (to, body) => {
        mail.push({ to, body });
      },
      record: () => {},
      smartMerge: { mergedHeads: () => [], mergedBaseHead: () => null },
      finisher: {
        launchPregate: () => ({ ok: false, why: 'not run in baseline' }),
        alive: () => false,
        readLog: () => null,
        refresh: (pr) => ({ result: 'merged', newHead: hexHead(pr.number, 'b') }),
      },
      repairCell: {
        policy: () => repairPolicy,
        board: () => ({ version: '0.4.11', ids: new Set(cells.map((c) => c.id)) }),
        add: (_v, input) => {
          cells.push({ id: input.id, body: input.body ?? '' });
        },
      },
    };

    try {
      const tick = await tickLand(deps);
      const staleDecision = tick.decisions.find((d) => d.pr === orphanStalePr.number)!;
      const youngDecision = tick.decisions.find((d) => d.pr === youngControlPr.number)!;
      const ledger = readLedger(stateRoot);

      const prHelp = await simCli(
        ['--config-dir', stateRoot, 'pr', '--help'],
        { mode: 'spawn', stateRoot, configRoot: stateRoot, allowPaths: [['pr']], timeoutMs: 30_000 }, // 출처: 내부 문서 `SMART-RECEIPT` · CLI 실측 1s (여유 상한)
      );

      const rerollSelected =
        staleDecision.next?.action.toLowerCase().includes('reroll') === true ||
        cells.some((c) => c.id.includes('REROLL'));

      console.log(
        JSON.stringify({
          cell: 'STALE-REROLL-1',
          baselineVerdict: rerollSelected ? 'green' : 'red',
          stalePrAction: staleDecision.action,
          stalePrCls: staleDecision.cls,
          stalePrNext: staleDecision.next,
          youngPrNext: youngDecision.next,
          addedCells: cells.map((c) => c.id),
          agingStages: ledger.filter((r) => r.event === 'aging').map((r) => `${r.pr}:${r.stage}`),
          prCliHasReroll: prHelp.stdout.includes('reroll'),
        }),
      );

      // origin/main RED baseline: stale orphan PR emits close-proposal instead of STALE-REROLL re-implementation.
      expect(rerollSelected).toBe(false);
      expect(staleDecision.action).toBe('skip');
      expect(staleDecision.cls).toBe('merge-conflict');
      expect(staleDecision.next).toEqual({ owner: 'TC', action: CLOSE_PROPOSAL_ACTION });
      expect(cells.map((c) => c.id)).toEqual(['LAND-REPAIR-44810']);
      expect(ledger.filter((r) => r.event === 'aging').map((r) => `${r.pr}:${r.stage}`)).toEqual(['40974:close-proposal']);
      expect(prHelp.exitCode).toBe(0);
      expect(prHelp.stdout.includes('reroll')).toBe(false);
      // E1 out-of-condition control PR keeps origin/main repair-cell route.
      expect(youngDecision.next).toEqual({
        owner: 'author',
        action: 'rework the semantic conflict (repair lane case · LAND-REPAIR cell)',
      });
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  },
  60_000,
);
