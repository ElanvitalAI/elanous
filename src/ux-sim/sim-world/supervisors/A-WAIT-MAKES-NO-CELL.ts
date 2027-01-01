// A pull request that waits its turn, or a host that keeps a login open, is reported again and again. Until 12-29 the third report became a P0 cell
// «Remove the cause of the repeated failure «dropped»». A wait makes no cell; a failure that comes back still does, also when it speaks of a wait.
import { failures, promoteRepeatFailures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LOGIN = 'Only a login that has not answered keeps this host open. Ask its brain once and restore it if that fails.';
const WAITS = [['dropped', 'pr', '#101'], ['busy-files', 'pr', '#102'], ['train.intake-skip', 'pr', '#103'], [LOGIN, 'host', 'host:room-7']] as const;
const FAILS = [['src/a.test.ts > the page opens', 'test', 'src/a.test.ts > the page opens'], ['the job was dropped: disk full', 'loop', 'loop:desk']] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-WAIT-MAKES-NO-CELL', title: 'A record that only says «this waits» never becomes a repair cell, however often it comes',
  async run(ctx) {
    const root = ctx.universeRoot, start = Date.parse('2026-12-29T02:00:00Z'), cells: string[] = [];
    for (let i = 0; i < 5; i++) for (const [line, kind, ref] of [...WAITS, ...FAILS]) recordFailure(line, { kind, ref, by: 'sim', head: 'a'.repeat(40) }, root, start + i * 60_000);
    promoteRepeatFailures(root, start + 3_600_000, (_board, cell) => { cells.push(cell.id); });
    const rows = failures(root), of = (line: string) => rows.find(row => row.line === line);
    ctx.recorder.event('promoted', { cells, rows: rows.map(row => [row.line, row.count, row.structCell ?? null]) });
    const wrong: string[] = [];
    for (const [line] of WAITS) {
      if (!of(line)) wrong.push(`«${line}» is no longer recorded`);
      else if (of(line)!.structCell) wrong.push(`«${line}» became the cell ${of(line)!.structCell}`);
    }
    for (const [line] of FAILS) if (!of(line)?.structCell) wrong.push(`«${line}» came ${of(line)?.count ?? 0} times and has no cell`);
    if (cells.length !== 2) wrong.push(`expected 2 cells, observed ${cells.length}: ${cells.join(', ')}`);
    return wrong.length ? simWorldFailure(wrong.join('\u2028')) : { ok: true };
  },
}];
