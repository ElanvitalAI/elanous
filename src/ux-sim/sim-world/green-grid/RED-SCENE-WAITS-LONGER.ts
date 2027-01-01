// 12-30: 416 runs in a day measured a scene again that was red on main; 321 of them brought the same line, 144 only because one busy file had changed.
// Real: the round and its book. Synthetic: the board, the servers and the store.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readVerifyBook, runGreenVerify, type VerifyCell } from '../../../kit/grid/green-verify.js';
import type { ProofState } from '../../../kit/cell-proof/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000, HOUR = 60 * MIN;
const again = (what: string): ProofState => ({ state: 'refused', next: 'prove', why: `its scene is red on main: item lost · ${what} changed after the scene proof: measure it again` });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'RED-SCENE-WAITS-LONGER', title: 'A scene that stays red on main is measured less and less often, and at once when it was changed', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'red-')), start = Date.parse('2026-12-30T10:00:00.000Z') + ctx.seed * MIN; let now = start;
  try {
    // One busy file changes in every round, so each cell asks for a new run in every round. All but GOOD are red on main each time.
    const cells = new Map(['BUSY', 'SHARED', 'SCENE', 'LANDED', 'PROMISE', 'MENDED', 'GOOD'].map(c => [c, { promise: 'p', landings: '1', state: again('the product') }])), green = new Set(['GOOD']);
    const doors = new Map<string, readonly string[]>(), runs: { cell: string; at: number }[] = [];
    const round = async (): Promise<void> => {
      await runGreenVerify(root, { now: () => now, cells: () => [...cells].map(([cell, c]) => ({ cell, organ: 'fleet', mark: String(now), ...c }) as VerifyCell), elsewhere: () => [], hosts: () => ['server'], read: () => { throw new Error('nothing to read'); },
        prove: (id, _host, names) => { doors.set(id, names); for (const cell of names) runs.push({ cell, at: now }); },
        said: id => ({ lines: doors.get(id)!.map(cell => ({ cell, ask: {}, outcome: green.has(cell) ? 'proved' : 'main-red' })) }),
        record: lines => lines.map(l => ({ cell: (l as { cell: string }).cell, kind: 'proof' as const, stored: true, outcome: 'main-red' })) },
        { doors: 1, cells: 20, readers: 0, attempts: 3, doorMs: HOUR, cellMs: MIN, readMs: 30 * MIN, asideMs: 24 * HOUR });
      now += 5 * MIN;
    };
    const until = async (hour: number, step = 0): Promise<void> => { while (now < start + hour * HOUR) { await round(); now += step; } };
    const times = (cell: string, from = 0): number => runs.filter(r => r.cell === cell && r.at >= start + from * HOUR).length;
    const wrong: string[] = [], want = (name: string, good: boolean, seen: unknown): void => { if (!good) wrong.push(`${name}: ${JSON.stringify(seen)}`); };
    await until(8);
    want('a red scene is measured four times in eight hours, not once an hour or more', times('BUSY') === 4, times('BUSY'));
    want('a cell that is good on main is not held back', times('GOOD') > 20, times('GOOD'));
    want('it waits, and does not stand aside for a person', readVerifyBook(root).aside.BUSY === undefined && Object.keys(readVerifyBook(root).tries).length === 0, readVerifyBook(root).aside);
    cells.get('SCENE')!.state = again('the scene'); cells.get('SHARED')!.state = again('a file that all scenes share'); cells.get('LANDED')!.landings = '1,2'; cells.get('PROMISE')!.promise = 'q'; await round(); await round();
    for (const cell of ['SCENE', 'LANDED', 'PROMISE']) want(`${cell}: what it is about changed, so it is measured at once`, times(cell, 8) >= 1, times(cell, 8));
    want('the others go on waiting', times('BUSY', 8) === 0, times('BUSY', 8));
    want('a change of the files that all scenes share ends no wait', times('SHARED', 8) === 0, times('SHARED', 8));
    green.add('MENDED'); await until(17);
    want('one that turned good is found by itself and is free again', times('MENDED', 8) > 5 && readVerifyBook(root).red?.MENDED === undefined, times('MENDED', 8));
    // The judge held a cell for another reason and its scene turned red: each reason keeps its own count.
    const file = join(root, 'loop-agents/grid/green-verify.json'), book = JSON.parse(readFileSync(file, 'utf8')); book.held = { MENDED: { key: 'p 1', n: 3, at: now, why: 'a hold' } }; writeFileSync(file, JSON.stringify(book)); green.delete('MENDED');
    book.doors = []; cells.get('MENDED')!.state = again('the product'); await until(23);
    want('a hold of the judge is not lost under the red', readVerifyBook(root).held?.MENDED?.n === 3 && readVerifyBook(root).held?.MENDED?.why === 'a hold' && readVerifyBook(root).red?.MENDED !== undefined, [readVerifyBook(root).held, readVerifyBook(root).red?.MENDED]);
    await until(120, 25 * MIN); const last = runs.filter(r => r.cell === 'BUSY').slice(-3).map(r => r.at);
    want('a red scene is never forgotten: once a day at the least', last[2]! - last[1]! <= 24 * HOUR + 35 * MIN && now - last[2]! <= 24 * HOUR + 35 * MIN, last.map(at => Math.round((at - start) / HOUR)));
    ctx.recorder.event('grid.red-waits', { busy: times('BUSY'), good: times('GOOD') });
    return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
} }];
