import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeCellLinkBoardScope, readCellLinkSweepRowsStrict } from './throughput-controller-live.js';
import { classifyCellLinkBoardScope, decideThroughput, renderThroughputBlock } from './throughput-controller.js';
import { NOW, base, rng } from '../../test/fixtures/throughput-controller-sim-fixtures.js';

describe('THROUGHPUT-CELL-LINK-BOARD-SCOPE — synthetic E4', () => {
  const scopeRoot = mkdtempSync(join(tmpdir(), 'tp-cell-link-scope-'));
  afterAll(() => rmSync(scopeRoot, { recursive: true, force: true }));

  test('separates 4 scenes simultaneously (current-linked 1 · other-linked 1 · unattributed 1 · source-read-failed 1) and excludes other-board lands from current denominator', () => {
    const stateRoot = join(scopeRoot, 'four-scenes');
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(stateRoot, 'land-graph', 'cell-link.jsonl'), [
      { at: NOW, version: '0.4.2', pr: 43001, mergedAt: NOW, action: 'attach', cells: ['CURR-CELL-A'], basis: 'cell-ref' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');

    const sweep = readCellLinkSweepRowsStrict(stateRoot);
    expect(sweep.error).toBeUndefined();
    expect(sweep.rows).toHaveLength(1);

    const pendingSeen: number[][] = [];
    const scope = probeCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43001, 43002, 43003, 43004],
      currentBoardItems: [
        { id: 'CURR-CELL-A', evidence: '#43001' },
      ],
      otherBoards: [
        { version: '0.4.3', items: [{ id: 'NEXT-CELL-B', evidence: 'pr:43002' }] },
      ],
      sweepRows: sweep.rows,
      readMergedPrs: (pending) => {
        pendingSeen.push([...pending]);
        return {
          metas: [{ number: 43003, title: 'chore: unrelated cleanup', body: '', headRef: 'chore/cleanup' }],
          errors: [{ pr: 43004, source: 'gh', error: 'gh refused: cooldown' }],
        };
      },
    });

    // Only unmatched PRs (#43003, #43004) queried gh — locally resolved #43001/#43002 skipped gh
    expect(pendingSeen).toEqual([[43003, 43004]]);
    expect(scope.comparedBoards).toEqual(['0.4.2', '0.4.3']);
    expect(scope.missingBoards).toEqual([]);
    expect(scope.currentBoardLinked).toEqual([43001]);
    expect(scope.otherBoardLinked).toEqual([
      { pr: 43002, version: '0.4.3', cell: 'NEXT-CELL-B', basis: 'checklist-cite' },
    ]);
    expect(scope.unattributed).toEqual([43003]);
    expect(scope.sourceReadFailed).toEqual([
      { pr: 43004, source: 'gh', error: 'gh refused: cooldown' },
    ]);
    expect(scope.boardUnknown).toEqual([43004]);
    // Current denominator = currentBoardLinked(1) + unattributed(1) = 2 (excludes otherBoardLinked #43002 and sourceReadFailed #43004)
    expect(scope.currentBoardDenominator).toBe(2);
    expect(scope.currentBoardUnlinked).toBe(1);

    const verdict = decideThroughput({
      ...base(rng(21)),
      version: '0.4.2',
      landsLastHour: 4,
      greensLastHour: 0,
      landsWithoutCell: scope.currentBoardUnlinked,
      cellLinkScope: scope,
    });
    expect(verdict.cellLinkScope).toEqual(scope);
    expect(verdict.unmeasured).toContain('cell-link-source-read-failed(1)');
    expect(verdict.unmeasured).toContain('cell-link-board-unknown(1)');
    const block = renderThroughputBlock(verdict);
    expect(block).toContain('연결 판 범위(0.4.2 · 비교판 0.4.2,0.4.3): 현판연결 1 · 타판연결 1(분모 제외) · 미귀속 1 · 소스읽기실패 1 · 판불명 1 · 현판분모 2');
  });

  test('L-CELL-LINK denominator excludes other-board lands (eliminates false alarm while still firing on genuine current-board gap)', () => {
    // 10 lands total: 2 linked on 0.4.2 + 8 linked on 0.4.3 (via checklist, #40437 sweep ledger, and #40350 PR body/branch)
    const noFalseAlarmScope = probeCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43101, 43102, 43103, 43104, 43105, 43106, 43107, 43108, 43109, 43110],
      currentBoardItems: [
        { id: 'CURR-1', evidence: '#43101' },
        { id: 'CURR-2', evidence: 'pr:43102' },
      ],
      otherBoards: [
        {
          version: '0.4.3',
          items: [
            { id: 'NEXT-1', evidence: '#43103' },
            { id: 'NEXT-2', evidence: 'pull/43104' },
            { id: 'NEXT-3', evidence: 'PREGATE-GREEN/43105-abcdef123456' },
            { id: 'NEXT-4' },
            { id: 'NEXT-5' },
            { id: 'NEXT-6' },
            { id: 'NEXT-7' },
            { id: 'NEXT-8' },
          ],
        },
      ],
      sweepRows: [
        { pr: 43106, version: '0.4.3', action: 'attach', cells: ['NEXT-4'], basis: 'cell-ref' },
        { pr: 43107, version: '0.4.3', action: 'auto-cell', cells: ['NEXT-5'], basis: 'title' },
        { pr: 43108, version: '0.4.3', action: 'linked', cells: ['NEXT-6'] },
      ],
      localPrMeta: new Map([
        [43109, { number: 43109, title: 'feat: next board cell (#43109)', body: '칸: NEXT-7' }],
        [43110, { number: 43110, title: 'feat: branch matched (#43110)', body: '', headRef: 'hand/next-8' }],
      ]),
      readMergedPrs: () => {
        throw new Error('gh must not be called when all PRs resolve locally');
      },
    });
    expect(noFalseAlarmScope.currentBoardLinked).toEqual([43101, 43102]);
    expect(noFalseAlarmScope.otherBoardLinked).toHaveLength(8);
    expect(noFalseAlarmScope.unattributed).toEqual([]);
    expect(noFalseAlarmScope.currentBoardDenominator).toBe(2);
    expect(noFalseAlarmScope.currentBoardUnlinked).toBe(0);

    const noFalseAlarmVerdict = decideThroughput({
      ...base(rng(22)),
      version: '0.4.2',
      landsLastHour: 10,
      greensLastHour: 1,
      landsWithoutCell: noFalseAlarmScope.currentBoardUnlinked,
      cellLinkScope: noFalseAlarmScope,
    });
    expect(noFalseAlarmVerdict.active.map(a => a.kind)).not.toContain('green-linkage');
    expect(noFalseAlarmVerdict.binding.kind).not.toBe('green-linkage');

    // Genuine gap: 1 linked on 0.4.2 + 5 unattributed + 4 linked on 0.4.3 → current denominator is 6 (not 10), 5 unlinked fires L-CELL-LINK
    const realGapScope = classifyCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43201, 43202, 43203, 43204, 43205, 43206, 43207, 43208, 43209, 43210],
      currentBoardItems: [{ id: 'CURR-ONLY', evidence: '#43201' }],
      otherBoards: [
        { version: '0.4.3', items: [{ id: 'NEXT-A', evidence: '#43207 #43208 #43209 #43210' }] },
      ],
    });
    expect(realGapScope.currentBoardLinked).toEqual([43201]);
    expect(realGapScope.otherBoardLinked).toHaveLength(4);
    expect(realGapScope.unattributed).toEqual([43202, 43203, 43204, 43205, 43206]);
    expect(realGapScope.currentBoardDenominator).toBe(6);
    expect(realGapScope.currentBoardUnlinked).toBe(5);

    const realGapVerdict = decideThroughput({
      ...base(rng(23)),
      version: '0.4.2',
      landsLastHour: 10,
      greensLastHour: 1,
      landsWithoutCell: realGapScope.currentBoardUnlinked,
      cellLinkScope: realGapScope,
    });
    expect(realGapVerdict.binding.kind).toBe('green-linkage');
    expect(realGapVerdict.lever.id).toBe('L-CELL-LINK');
    expect(realGapVerdict.binding.signal).toContain('5 of 6 0.4.2 lands');
    expect(realGapVerdict.binding.signal).toContain('타판연결 4 분모 제외');
  });

  test('gh read refusal, missing other-board checklist, and corrupt cell-link.jsonl fail closed (never converted to 0 or linked)', () => {
    // 1) Global gh refusal on all unmatched PRs: never turned into 0 unlinked or linked
    const ghRefusedScope = probeCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43301, 43302],
      currentBoardItems: [{ id: 'CURR-A', evidence: '' }],
      otherBoards: [{ version: '0.4.3', items: [{ id: 'NEXT-A', evidence: '' }] }],
      readMergedPrs: () => ({ globalError: 'gh refused: budget' }),
    });
    expect(ghRefusedScope.currentBoardLinked).toEqual([]);
    expect(ghRefusedScope.otherBoardLinked).toEqual([]);
    expect(ghRefusedScope.unattributed).toEqual([]);
    expect(ghRefusedScope.sourceReadFailed).toEqual([
      { pr: 43301, source: 'gh', error: 'gh refused: budget' },
      { pr: 43302, source: 'gh', error: 'gh refused: budget' },
    ]);
    expect(ghRefusedScope.boardUnknown).toEqual([43301, 43302]);
    expect(ghRefusedScope.currentBoardDenominator).toBeNull();
    expect(ghRefusedScope.currentBoardUnlinked).toBeNull();

    const ghRefusedVerdict = decideThroughput({
      ...base(rng(24)),
      version: '0.4.2',
      landsLastHour: 2,
      greensLastHour: 0,
      landsWithoutCell: ghRefusedScope.currentBoardUnlinked,
      cellLinkScope: ghRefusedScope,
    });
    expect(ghRefusedVerdict.unmeasured).toContain('cell-link-source-read-failed(2)');
    expect(ghRefusedVerdict.unmeasured).toContain('cell-link-board-unknown(2)');
    expect(renderThroughputBlock(ghRefusedVerdict)).toContain('현판분모 ?');

    // 2) Missing other-board checklist puts unmatched PR in boardUnknown + missingBoards
    const missingBoardScope = classifyCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43310, 43311],
      currentBoardItems: [{ id: 'CURR-A', evidence: '#43310' }],
      otherBoards: [{ version: '0.4.3', items: null, readError: 'sqlite busy' }],
    });
    expect(missingBoardScope.missingBoards).toEqual([{ version: '0.4.3', error: 'sqlite busy' }]);
    expect(missingBoardScope.currentBoardLinked).toEqual([43310]);
    expect(missingBoardScope.unattributed).toEqual([]);
    expect(missingBoardScope.boardUnknown).toEqual([43311]);
    expect(missingBoardScope.sourceReadFailed).toEqual([{ source: 'checklist(0.4.3)', error: 'sqlite busy' }]);

    // 3) Corrupt cell-link.jsonl fails closed via readCellLinkSweepRowsStrict
    const corruptState = join(scopeRoot, 'corrupt-sweep');
    mkdirSync(join(corruptState, 'land-graph'), { recursive: true });
    writeFileSync(join(corruptState, 'land-graph', 'cell-link.jsonl'), '{BROKEN_JSON\n');
    const corruptSweep = readCellLinkSweepRowsStrict(corruptState);
    expect(corruptSweep.rows).toEqual([]);
    expect(corruptSweep.error).toContain('cell-link.jsonl');
    const corruptScope = classifyCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43320],
      currentBoardItems: [{ id: 'CURR-A', evidence: '' }],
      sweepRows: corruptSweep.rows,
      sweepReadError: corruptSweep.error,
    });
    expect(corruptScope.currentBoardLinked).toEqual([]);
    expect(corruptScope.boardUnknown).toEqual([43320]);
    expect(corruptScope.currentBoardDenominator).toBeNull();
    expect(corruptScope.currentBoardUnlinked).toBeNull();
  });
});
