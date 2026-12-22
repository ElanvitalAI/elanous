// WORK-NEXT-LIGHT: a whole-history reader that names the rows it uses gets exactly the rows it got by filtering all of them.
import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFacts, type Fact, type FactFilter } from './ledger.js';
import { HAND_WORK_FACTS, handWorkEvents } from './work-event.js';

const row = (o: Partial<Fact> & { type: Fact['type'] }): string => JSON.stringify({ ts: '2026-12-22T01:00:00.000Z', ...o });

test('only = the same rows in the same order as filtering the whole ledger, across read chunks and a torn tail', () => {
  const dir = mkdtempSync(join(tmpdir(), 'facts-only-'));
  try {
    const path = join(dir, 'facts.jsonl');
    const filler = row({ type: 'mail', ref: '한글 채움 '.repeat(300) }) + '\n';
    const kinds = [
      row({ type: 'work', seat: 'HAND-01', cell: 'CELL-가', state: 'claimed' }),
      row({ type: 'work', seat: 'HAND-01', cell: 'CELL-가', state: 'continue' }),
      row({ type: 'cell', cell: 'CELL-가', state: 'green', doneBy: 'hand-01' }),
      row({ type: 'hand', seat: 'HAND-01', cell: 'CELL-가', state: 'released' }),
      row({ type: 'phase', kind: 'world.phase', state: 'burst' }),
      row({ type: 'mail', ref: 'quotes "type":"work" and "state":"claimed" in its text', state: 'sent' }),
      row({ type: 'work', seat: 'HAND-02', cell: 'B', state: 'pr-opened', ts: '2026-12-23T00:00:00.000Z' }),
      '{"type":"work","state":"claimed", torn',
    ];
    writeFileSync(path, '');
    // far more than one read chunk, and one row longer than a chunk
    for (let i = 0; i < 9; i += 1) appendFileSync(path, filler.repeat(150) + kinds.join('\n') + '\n');
    appendFileSync(path, row({ type: 'mail', ref: 'x'.repeat(filler.length * 1200) }) + '\n' + kinds.join('\n') + '\n' + kinds[0]); // no final newline
    const all = readFacts({ path }).facts;
    const same = (only: FactFilter) => {
      const want = all.filter(f => only.types.includes(f.type) && (!only.states || only.states.includes(f.state ?? '')));
      expect(want).not.toEqual([]);
      expect(readFacts({ path, only }).facts).toEqual(want);
    };
    same({ types: ['phase'] });
    same({ types: ['work', 'cell'] });
    same({ types: ['hand'], states: ['released'] });
    same(HAND_WORK_FACTS);
    expect(handWorkEvents(readFacts({ path, only: HAND_WORK_FACTS }).facts)).toEqual(handWorkEvents(all));
    const until = new Date('2026-12-22T12:00:00.000Z');
    expect(readFacts({ path, until, only: { types: ['work'] } }).facts).toEqual(readFacts({ path, until }).facts.filter(f => f.type === 'work'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('only on a missing or empty ledger reads nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'facts-only-'));
  try {
    const path = join(dir, 'facts.jsonl');
    expect(readFacts({ path, only: { types: ['work'] } }).facts).toEqual([]);
    writeFileSync(path, '');
    expect(readFacts({ path, only: { types: ['work'] } }).facts).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
