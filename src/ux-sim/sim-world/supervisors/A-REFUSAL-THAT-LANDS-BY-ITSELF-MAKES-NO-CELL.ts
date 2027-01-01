import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repairCellDeps } from '../../../cli/land-graph-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { PrInfo, TickResult } from '../../../land-graph/land-graph.js';
import { repairCellPass } from '../../../land-graph/repair-cell.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-REFUSAL-THAT-LANDS-BY-ITSELF-MAKES-NO-CELL',
  title: 'A missing or old check makes a repair cell only when it still stands after hours, and never a second one beside the next board',
  async run(ctx) {
    const root = join(ctx.universeRoot, `lrw-${ctx.engine}-${ctx.seed}`);
    mkdirSync(join(root, 'release', '0.9.1'), { recursive: true });
    setElanousConfigDir(root, 'programmatic');
    try {
      const begin = Date.now();
      // The night of 12-31: 0.9.1 is cut and not yet published, its open cells already stand on 0.9.2.
      writeSchedule('0.9.1', { cutAt: new Date(begin - HOUR).toISOString() }, 'SIM', root);
      writeSchedule('0.9.2', { cutAt: new Date(begin + 23 * HOUR).toISOString() }, 'SIM', root);
      setBoard({ to: '0.9.1', by: 'OP', cause: 'sim', ledgerRoot: root });
      writeFileSync(join(root, 'release', '0.9.1', 'cut.json'), '{"sha":"sim"}\n');
      addItem('0.9.1', { id: 'BEFORE-THE-CUT', title: 'an earlier cell', doneCriterion: 'done' });
      addItem('0.9.2', { id: 'LAND-REPAIR-101', title: 'the repair of 101 moved here', doneCriterion: 'done' });

      const pr = (number: number, head: string): PrInfo => ({ number, state: 'OPEN', head: head.repeat(40), base: 'main', draft: false, title: `work ${number}`, author: 'OP', files: ['src/a.ts'] });
      const tick = (hours: number, rows: readonly (readonly [number, string, NonNullable<TickResult['decisions'][number]['cls']>])[], live = true): Record<string, string> => {
        const prs = rows.map(([n, head]) => pr(n, head)), at = new Date(begin + hours * HOUR);
        const decisions: TickResult['decisions'] = rows.map(([n, head, cls]) => ({ pr: n, head: head.repeat(40), action: 'refuse', cls, why: `refused for ${cls}`, next: { owner: 'author', action: 'fix' } }));
        const deps = repairCellDeps().repairCell!;
        const got = repairCellPass({ ...deps, ...(deps.wait ? { wait: { ...deps.wait, now: () => at } } : {}) }, decisions, new Map(prs.map(p => [p.number, p])), [], live);
        assert.equal(got.error, undefined);
        return Object.fromEntries(got.outcomes.map(o => [String(o.pr), o.action]));
      };
      const cells = (version: string): string[] => listChecklist(version).items.map(i => i.id).filter(id => id.startsWith('LAND-REPAIR-')).sort();

      const first = tick(0, [[101, 'a', 'merge-conflict'], [102, 'a', 'no-receipt'], [103, 'a', 'merge-conflict'], [104, 'a', 'stale-head'], [105, 'a', 'no-receipt']]);
      assert.deepEqual(cells('0.9.1'), [], 'no repair cell is made on the board that is already cut');
      assert.deepEqual(first, { 101: 'skip', 102: 'waits', 103: 'added', 104: 'waits', 105: 'waits' }, 'a conflict gets its cell at once, a missing or old check waits');
      // 105 landed by itself; 104 has a new head after 5 hours, which starts its wait anew.
      assert.deepEqual(tick(5, [[102, 'a', 'no-receipt'], [104, 'b', 'stale-head']]), { 102: 'waits', 104: 'waits' }, 'five hours are not enough');
      assert.deepEqual(tick(6.1, [[102, 'a', 'no-receipt'], [104, 'b', 'stale-head']]), { 102: 'added', 104: 'waits' }, 'after six hours the refusal that still stands gets its cell');
      // Ever new heads: seen all the same after a day.
      for (const [hours, head] of [[10, 'c'], [15, 'd'], [20, 'e'], [23.9, 'f']] as const) assert.deepEqual(tick(hours, [[104, head, 'no-receipt']]), { 104: 'waits' });
      assert.deepEqual(tick(24.1, [[104, '9', 'no-receipt']]), { 104: 'added' }, 'a day after the very first refusal new heads no longer help');
      assert.deepEqual(cells('0.9.2'), ['LAND-REPAIR-101', 'LAND-REPAIR-102', 'LAND-REPAIR-103', 'LAND-REPAIR-104']);
      assert.deepEqual(tick(30, [[106, 'a', 'no-receipt']], false), { 106: 'waits' }, 'a plan says the same');

      // What the landing line's own list shows.
      const { fileRefusalWaits, waitingRefusals } = await import('../../../land-graph/repair-wait.js');
      const home = join(root, 'shown'), book = fileRefusalWaits(home), now = new Date(begin + 3 * HOUR), iso = (h: number): string => new Date(begin + h * HOUR).toISOString();
      book.write({ 7: { first: iso(-1), head: 'b'.repeat(40), headAt: iso(1), seen: iso(3), cls: 'no-receipt' }, 8: { first: iso(-9), head: 'c'.repeat(40), headAt: iso(-9), seen: iso(3), cls: 'no-receipt' }, 9: { first: iso(0), head: 'd'.repeat(40), headAt: iso(0), seen: iso(1), cls: 'stale-head' } });
      assert.deepEqual(waitingRefusals({ ...book, now: () => now }), ['#7 @bbbbbbbbbbbb no-receipt for 2.0 h, first refused 4.0 h ago · repair cell in 4.0 h'], 'the waiting one is listed with its age');
      writeFileSync(join(home, 'repair-waits.json'), '{');
      assert.match(waitingRefusals(book)[0] ?? '', /cannot be read/u, 'a broken record says so');
      // A broken record holds no cell back.
      const real = repairCellDeps().repairCell!, p = pr(107, 'a');
      const broken = repairCellPass({ ...real, wait: book }, [{ pr: 107, head: p.head, action: 'refuse', cls: 'no-receipt', why: 'x', next: { owner: 'author', action: 'fix' } }], new Map([[107, p]]), [], true);
      assert.deepEqual(broken.outcomes.map(o => o.action), ['added']);
      ctx.recorder.event('repair-cells', { cells: cells('0.9.2') });
      return { ok: true };
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      return simWorldFailure(error.message.split('\n')[0]!, `expected ${JSON.stringify(error.expected)}, observed ${JSON.stringify(error.actual)}`);
    } finally { resetElanousConfigDir(); }
  },
}];
