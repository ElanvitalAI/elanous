// 12-29: for a whole day the readers read the same three cells about 40 times an hour, each time with the same answer. 12-30: 65 of 86 readings in two hours were second readings
// of refused cells, while cells nobody had read waited. Real: the round, its graph, its book. Synthetic: the board, the readers and the store.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readVerifyBook, runGreenVerify, type VerifyCell } from '../../../kit/grid/green-verify.js';
import type { ProofState } from '../../../kit/cell-proof/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000, HOUR = 60 * MIN, SECOND: ProofState = { state: 'waits', next: 'read', why: 'one reader sees a critical gap: another one is asked about it' }, NEW: ProofState = { state: 'waits', next: 'read', why: 'the scene proof is not read yet', unread: true };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'READERS-TAKE-WHAT-IS-NEW', title: 'New scenes are read first, and a reading that changes nothing is not repeated all day', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'readers-')); let now = Date.parse('2026-12-29T10:00:00.000Z') + ctx.seed * MIN;
  try {
    const states = new Map<string, ProofState>(), doors = new Map<string, string>(), read: string[] = []; let main = 'a';
    // STUCK: its reading is stored and it asks the same again. The others move on after one reading: SECOND-n to refused, NEW-n to its second reader, TWICE needs two readings.
    for (const c of ['STUCK', 'SECOND-1', 'SECOND-2', 'SECOND-3']) states.set(c, SECOND);
    for (const c of ['NEW-1', 'NEW-2', 'TWICE']) states.set(c, NEW);
    const cells = (): VerifyCell[] => [...states].map(([cell, state]) => ({ cell, promise: 'p', organ: 'judge', landings: '1', mark: `${main} ${cell}`, state }) as VerifyCell);
    const round = async (): Promise<void> => {
      await runGreenVerify(root, { now: () => now, cells, elsewhere: () => [], hosts: () => [], prove: () => { throw new Error('nothing to prove'); }, read: (id, cell) => { read.push(cell); doors.set(id, cell); },
        said: id => ({ lines: [{ kind: 'reading', cell: doors.get(id)! }] }),
        record: lines => lines.map(l => { const cell = (l as { cell: string }).cell; if (cell !== 'STUCK') states.set(cell, states.get(cell) === NEW && cell !== 'NEW-1' ? SECOND : { state: 'refused', why: 'both say so' }); return { cell, kind: 'reading', stored: true } as never; }) },
        { doors: 1, cells: 1, readers: 2, attempts: 3, doorMs: HOUR, cellMs: MIN, readMs: 30 * MIN, asideMs: 24 * HOUR });
      now += 4 * MIN;
    };
    const wrong: string[] = [], want = (name: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) wrong.push(`${name}: ${JSON.stringify(seen)}, expected ${JSON.stringify(expected)}`); };
    const times = (cell: string): number => read.filter(c => c === cell).length;
    await round(); await round();
    want('the three new scenes are read before any second reading', [...read.slice(0, 3)].sort(), ['NEW-1', 'NEW-2', 'TWICE']);
    for (let i = 0; i < 60; i++) await round();   // four hours
    want('the cell whose reading changes nothing is read three times', times('STUCK'), 3);
    want('it stands aside with its cause', readVerifyBook(root).aside.STUCK?.why.includes('asks the same again'), true);
    want('every other cell was read as often as it asked', ['NEW-1', 'NEW-2', 'TWICE', 'SECOND-1', 'SECOND-2', 'SECOND-3'].map(times), [1, 2, 2, 1, 1, 1]);
    want('and none of them stands aside or counts a try', [Object.keys(readVerifyBook(root).aside), readVerifyBook(root).tries], [['STUCK'], {}]);
    main = 'b'; await round(); await round();
    want('something about it changed: it is read again', times('STUCK') > 3, true);
    ctx.recorder.event('grid.readers', { read: read.length, stuck: times('STUCK') });
    return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
} }];
