import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seePiece } from '../../../kit/grid/captain-live.js';
import type { CarryPorts } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { askToGrow, lockPartLists, makePartListChunk, PART_LIST_PATH, partCheckText, partListErrors, readPartLists } from '../../../kit/grid/part-lists.js';
import type { LockedCell, LockedPart } from '../../../kit/grid/green-measure.js';
import { readUndoStore } from '../../../kit/undo-records/store.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { chunkOf } from '../fleet/grid-borrows.js';

export async function partWorld(root: string, mode: 'missing' | 'start' | 'go' | 'grow') {
  const previous = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = join(root, 'state');
  try { return await runPartWorld(root, mode); }
  finally { if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous; }
}

async function runPartWorld(root: string, mode: 'missing' | 'start' | 'go' | 'grow') {
  const cells = Array.from({ length: mode === 'missing' || mode === 'grow' ? 1 : mode === 'go' ? 40 : 3 }, (_, i) => ({ cell: `SC-${i + 1}`, rows: [['C1', 'The door opens and closes'], ['U1', 'A person presses the button']] as [string, string][] }));
  const file = join(root, 'locked.jsonl'), before: number[] = []; let writes = 0, reads = 0, readerSessions = 0;
  const locked = (): LockedCell[] => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as LockedCell) : [];
  const part = (row: string, text: string): LockedPart => ({ row, part: text, kind: 'promise', event: 'button', expect: text });
  const all = [part('C1', 'opens'), part('C1', 'closes'), part('U1', 'opens when pressed')];
  // A sealed list that left the closing out: the grid is asked for what is missing.
  if (mode === 'grow') lockPartLists(file, cells.map(c => ({ ...c, parts: [all[0]!, all[2]!] })), { writtenBy: 'first', secondReader: 'reader', now: new Date(0) });
  const asking = mode === 'grow' ? cells.map(c => askToGrow(locked(), c.cell, c.rows, 'the closing is in no part')) : cells;
  const made = makePartListChunk({ batch: 'lists', captain: 'one', base: '0'.repeat(40), places: 1, cells: asking, size: mode === 'go' ? opsNumber('grid-green-measure.yaml#piece_cells') : cells.length });
  let world!: Awaited<ReturnType<typeof chunkOf>>, atDeath = 0, stopped!: () => void, killed = false, nextRun: ReturnType<typeof world.run> | undefined; const died = new Promise<void>(ok => { stopped = ok; });
  world = await chunkOf(root, mode, { pieces: made.envelopes.length, tries: made.tries, keepMost: 10_000_000, ...(mode === 'go' ? { want: 0 } : {}), work: i => made.envelopes[i]!,
    ...(mode !== 'go' ? {} : {
      place: async (estate: Parameters<NonNullable<CarryPorts['place']>>[0]) => {
        const next = join(root, mode, 'next'); mkdirSync(next, { recursive: true });
        for (const head of estate.commits) execFileSync('git', ['-C', world.repo('res-1'), 'fetch', '-q', world.repo('hq'), head]);
        writeFileSync(join(next, 'chunk.json'), JSON.stringify(estate.chunk)); writeFileSync(join(next, 'receipts.jsonl'), estate.rows.map(row => `${JSON.stringify(row)}\n`).join(''));
        mkdirSync(join(next, 'ask')); for (const q of estate.questions) writeFileSync(join(next, 'ask', `${q.envelope}-${q.head}.json`), JSON.stringify(q));
        return { at: 'res-1', dir: next };
      },
      begin: (at: string, dir: string, lease: Parameters<NonNullable<CarryPorts['begin']>>[2]) => { writeFileSync(join(dir, 'lease.json'), JSON.stringify(lease)); nextRun = world.run(world.tick, dir, at); return true as const; },
    }),
    see: (c, e, h, j, cuts) => seePiece(world.book.dir, world.repo(world.book.at), c, e, h, j, cuts),
    beforeBody: async () => { if (mode !== 'go' || writes !== 2 || killed) return; while (locked().length < cells.length / 2) await world.tick(); killed = true; atDeath = locked().length; world.w.gone.add('cap-server'); stopped(); await new Promise<void>(() => {}); },
    writes: e => { before.push(locked().length); const n = writes++, asked = JSON.parse(e.do.split('\nCELLS\n')[1]!.split('\n')[0]!) as Parameters<typeof partListErrors>[0]; return { [PART_LIST_PATH]: JSON.stringify({ cells: asked.map(c => ({ cell: c.cell, parts: mode === 'go' && n === 1 ? [] : mode === 'grow' && n === 0 ? [all[1], all[2]] : mode === 'missing' && n === 0 ? [all[0]] : mode === 'missing' && n === 1 ? [all[0], all[2]] : all })) }) }; },
    reader: q => async () => { assert.ok(q.text.includes(partCheckText)); assert.doesNotMatch(q.text, /JSON array/u); const no = mode === 'missing' && reads++ === 0;
      // A line about the waiting comes between the work and the yes: it names no writer and takes none away.
      if (mode === 'start') appendFileSync(join(world.book.dir, 'receipts.jsonl'), `${JSON.stringify({ settled: 'said', envelope: q.envelope, head: q.head, why: 'waits for its reader' })}\n`);
      return { state: 'done', sessionId: `reader-${q.envelope}-${++readerSessions}`, summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} ${no ? 'no C1 missing: the close promise' : 'yes every row is whole'}`).join('\n')}\nGRID_END`, answeredBy: [{ provider: 'agy', model: 'fixture' }] }; },
    savePartLists: (id, head, writtenBy, secondReader) => {
      const e = world.book.chunk.envelopes.find(x => envelopeId(x) === id)!;
      const asked = JSON.parse(e.do.split('\nCELLS\n')[1]!.split('\n')[0]!) as Parameters<typeof partListErrors>[0];
      lockPartLists(file, readPartLists(world.repo('hq'), world.base, head, asked), { writtenBy, secondReader, now: new Date(world.w.now) }); return true;
    } });
  let repeated: string[] = [];
  if (mode === 'go') {
    void world.run(); await died;
    const first = world.w.here[0]!, n = world.w.here.length, getNext = () => nextRun; await world.tick(); const running = getNext(); assert.ok(running, 'the carrier placed the next captain');
    const end = await running; await world.tick(); assert.equal(end.stuck, 0, JSON.stringify(end));
    repeated = world.w.here.slice(n).filter(id => id === first);
    assert.equal(locked().length, cells.length, JSON.stringify({ end, rows: world.book.rows, kept: world.book.kept, listKept: world.book.listKept }));
  } else { const end = await world.run(); await world.tick(); assert.equal(end.stuck, 0, JSON.stringify(end)); }
  return { writes, reads, before, locked: locked(), records: readUndoStore(join(root, 'state')).records, atDeath, repeated };
}
