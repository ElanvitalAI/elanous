import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyCellLinkBoardScope } from '../../../loops/throughput-board-scope.js';
import { classifyCellLinkBoardScope as publicClassifier } from '../../../loops/throughput-controller.js';
import { probeCellLinkBoardScope, readCellLinkSweepRowsStrict } from '../../../loops/throughput-controller-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-THROUGHPUT-CONTROLLER-0963B3',
  title: 'Throughput controller preserves board scope after extraction',
  async run({ universeRoot, recorder }) {
    const lines = (name: string) => readFileSync(join(import.meta.dir, '../../../loops', name), 'utf8').split('\n').length - 1;
    const controller = lines('throughput-controller.ts');
    const scope = lines('throughput-board-scope.ts');
    recorder.event('structure', { controller, scope });
    // Baseline at c5106b9e75d9. Keep the public entry point bound to the extracted implementation.
    if (controller >= 1160 || scope === 0 || publicClassifier !== classifyCellLinkBoardScope) {
      return { ok: false, diff: 'Expected a smaller controller exporting the board classifier' };
    }

    const dir = join(universeRoot, 'land-graph');
    mkdirSync(dir, { recursive: true });
    const ledger = join(dir, 'cell-link.jsonl');
    const probe = (landedPrs: number[]) => {
      const sweep = readCellLinkSweepRowsStrict(universeRoot);
      return probeCellLinkBoardScope({
        currentVersion: '0.4.13', currentBoardItems: [], landedPrs, sweepRows: sweep.rows,
        ...(sweep.error ? { sweepReadError: sweep.error } : {}),
      });
    };
    writeFileSync(ledger, [
      '{"pr":41001,"version":"0.4.13-rc","action":"linked","cells":["CURRENT"]}',
      '{"pr":41002,"version":"0.4.14","action":"attach","cells":["NEXT"]}',
    ].join('\n'));
    const ok = probe([41001, 41002, 41003, 41003]);
    recorder.event('board.scope', { ...ok });
    if (ok.currentBoardLinked.join() !== '41001' || ok.otherBoardLinked.length !== 1 ||
        ok.otherBoardLinked[0]?.pr !== 41002 || ok.unattributed.join() !== '41003' ||
        ok.currentBoardDenominator !== 2 || ok.currentBoardUnlinked !== 1) {
      return { ok: false, diff: JSON.stringify(ok) };
    }

    writeFileSync(ledger, '{broken');
    const broken = probe([41003]);
    recorder.event('board.corrupt', { ...broken });
    return broken.boardUnknown.join() === '41003' && broken.sourceReadFailed[0]?.source === 'cell-link.jsonl' &&
      broken.currentBoardDenominator === null && broken.currentBoardUnlinked === null
      ? { ok: true } : { ok: false, diff: JSON.stringify(broken) };
  },
}];
