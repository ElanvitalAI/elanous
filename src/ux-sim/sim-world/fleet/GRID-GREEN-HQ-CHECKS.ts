import assert from 'node:assert/strict';
import { carryOnce } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { sampleCells } from '../../../kit/grid/green-chunk.js';
import type { SimWorldScenario } from '../types.js';
import { chunkOf } from './grid-borrows.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-GREEN-HQ-CHECKS', title: 'HQ checks a sample on a different server before taking a piece', async run(ctx) {
  const errors: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); } catch (error) { errors.push(`${name}: ${String(error)}`); } };
  try {
    for (const different of [false, true]) await check(different ? 'different' : 'agrees', async () => {
      const c = await chunkOf(ctx.universeRoot, different ? 'different' : 'agree', { pieces: 1, hosts: 1, want: 0 });
      const e = { ...c.book.chunk.envelopes[0]!, measurement: { locked: [], patches: {}, stored: [] } }, id = envelopeId(e), head = 'a'.repeat(40);
      Object.assign(c.book, { chunk: { ...c.book.chunk, envelopes: [e] } });
      const proposals = ['A', 'B'].map(cell => ({ cell, row: 'R', text: 'row', scene: 'fleet/example', parts: [{ text: 'part', patch: 'patch' }] }));
      const results = proposals.map(p => ({ record: { cell: p.cell, row: 'R', part: 'part', scene: p.scene, rowHash: 'hash', patch: 'patch', sceneFiles: {}, productFiles: {}, without: 'red' }, reason: '', withRunId: 'one', withoutRunId: 'two' }));
      const sampled = sampleCells(head, ['A', 'B'], 1);
      let starts = 0, returned = 0, written: unknown;
      const answers: unknown[] = [];
      Object.assign(c.carry, { look: () => ({ out: [], keep: [{ envelope: id, head }], without: [], ended: false, quiet: 0 }), keep: () => ({ ok: true }),
        put: (_h: string, _d: string, name: string, value: unknown) => { if (name === `kept/${id}.json`) answers.push(value); return true; },
        lendCheck: async () => [{ seat: 'sample', epoch: 1, places: 1 }], hostOf: () => 'other', back: async () => { returned++; },
        measured: () => ({ envelope: id, head, whole: ['A', 'B'], left: [], proposals, results }),
        startCheck: (host: string, _head: string, rows: typeof proposals) => { assert.notEqual(host, c.book.at); assert.deepEqual(rows.map(r => r.cell), sampled); starts++; return true; },
        readCheck: () => results.filter(r => sampled.includes(r.record.cell)).map(r => ({ ...r, record: { ...r.record, without: different ? 'green' : 'red' } })), saveProposals: (_e: string, _h: string, rows: unknown) => { written = rows; return true; } });
      await carryOnce(c.book, c.carry); assert.equal(answers.length, 0, 'must wait for independent measurement');
      await carryOnce(c.book, c.carry);
      const answer = answers.at(-1);
      if (different) {
        assert.ok(answer && typeof answer === 'object' && 'no' in answer && typeof answer.no === 'string');
        assert.match(answer.no, /sample differs.*without/u); assert.equal(written, undefined);
      } else { assert.deepEqual(answer, { head }); assert.deepEqual(written, proposals); }
      assert.equal(starts, 1); assert.equal(returned, 1); ctx.recorder.event('grid.check', { case: different ? 'different' : 'agrees' });
    });
    await check('no room and restart', async () => {
      const c = await chunkOf(ctx.universeRoot, 'waiting', { pieces: 1, hosts: 1, want: 0 });
      const e = { ...c.book.chunk.envelopes[0]!, measurement: { locked: [], patches: {}, stored: [] } }, id = envelopeId(e), head = 'b'.repeat(40);
      Object.assign(c.book, { chunk: { ...c.book.chunk, envelopes: [e] } });
      const proposal = { cell: 'B', row: 'R', text: 'row', scene: 'fleet/example', parts: [{ text: 'part', patch: 'patch' }] };
      const result = { record: { cell: 'B', row: 'R', part: 'part', scene: proposal.scene, rowHash: 'hash', patch: 'patch', sceneFiles: {}, productFiles: {}, without: 'red' }, reason: '', withRunId: 'one', withoutRunId: 'two' };
      let room = false, ready = false, starts = 0, reads = 0, answers: unknown[] = [], returned = 0;
      Object.assign(c.carry, { look: () => ({ out: [], keep: [{ envelope: id, head }], without: [], ended: false, quiet: 0 }), keep: () => ({ ok: true }),
        put: (_h: string, _d: string, name: string, value: unknown) => { if (name === `kept/${id}.json`) answers.push(value); return true; },
        lendCheck: async (_id: string, without: string[]) => { assert.ok(without.includes(c.book.at)); return room ? [{ seat: 'sample', epoch: 1, places: 1 }] : []; },
        hostOf: () => 'other', back: async () => { returned++; }, measured: () => { reads++; return { envelope: id, head, whole: ['B'], left: [], proposals: [proposal], results: [result] }; },
        startCheck: () => { starts++; return true; }, readCheck: () => ready ? [result] : null, saveProposals: () => true });
      await check('no room', async () => { const noRoom = await carryOnce(c.book, c.carry); assert.match(noRoom.note ?? '', /no other server/u); assert.equal(starts, 0); assert.equal(answers.length, 0); ctx.recorder.event('grid.check', { case: 'no room' }); });
      await check('restart', async () => {
        room = true; await carryOnce(c.book, c.carry); assert.equal(starts, 1); assert.equal(reads, 1);
        const restarted = JSON.parse(JSON.stringify(c.book)); await carryOnce(restarted, c.carry); assert.equal(starts, 1); assert.equal(answers.length, 0);
        ready = true; await carryOnce(restarted, c.carry); assert.deepEqual(answers.at(-1), { head }); assert.equal(returned, 1); assert.equal(reads, 1); ctx.recorder.event('grid.check', { case: 'restart' });
      });
    });
    await check('captain dies', async () => {
      const c = await chunkOf(ctx.universeRoot, 'handover-check', { pieces: 1, hosts: 1, want: 0 });
      const e = { ...c.book.chunk.envelopes[0]!, measurement: { locked: [], patches: {}, stored: [] } }, id = envelopeId(e), head = 'c'.repeat(40), old = c.book.at;
      Object.assign(c.book, { chunk: { ...c.book.chunk, envelopes: [e] }, rows: [{ settled: 'measured', envelope: id, head }] });
      const proposal = { cell: 'C', row: 'R', text: 'row', scene: 'fleet/example', parts: [{ text: 'part', patch: 'patch' }] };
      const result = { record: { cell: 'C', row: 'R', part: 'part', scene: proposal.scene, rowHash: 'hash', patch: 'patch', sceneFiles: {}, productFiles: {}, without: 'red' }, reason: '', withRunId: 'one', withoutRunId: 'two' };
      let dead = false, ready = false, starts = 0, target = '', answer: unknown;
      Object.assign(c.carry, { look: (host: string) => dead && host === old ? null : ({ out: [], keep: [{ envelope: id, head }], without: [], ended: false, quiet: 0 }), keep: () => ({ ok: true }),
        put: (host: string, _dir: string, name: string, value: unknown) => { if (name === `kept/${id}.json`) { target = host; answer = value; } return true; },
        lendCheck: async () => [{ seat: 'sample', epoch: 1, places: 1 }], hostOf: () => 'other', back: async () => {},
        measured: () => ({ envelope: id, head, whole: ['C'], left: [], proposals: [proposal], results: [result] }), startCheck: () => { starts++; return true; },
        readCheck: () => ready ? [result] : null, saveProposals: () => true,
        machineEnded: (host: string) => dead && host === old, place: async () => ({ at: 'next', dir: '~/next' }), begin: () => true });
      await carryOnce(c.book, c.carry); dead = true; await carryOnce(c.book, c.carry); assert.equal(c.book.at, 'next');
      ready = true; await carryOnce(c.book, c.carry); assert.equal(starts, 1); assert.equal(target, 'next'); assert.deepEqual(answer, { head });
      ctx.recorder.event('grid.check', { case: 'captain dies' });
    });
    await check('new head and bounded retry', async () => {
      const c = await chunkOf(ctx.universeRoot, 'retry-check', { pieces: 1, hosts: 1, want: 0 });
      const e = { ...c.book.chunk.envelopes[0]!, measurement: { locked: [], patches: {}, stored: [] } }, id = envelopeId(e);
      Object.assign(c.book, { chunk: { ...c.book.chunk, envelopes: [e] } });
      let head = 'd'.repeat(40), starts = 0, returned = 0, host = '', gone = false;
      const answers: Array<{ head: string; no?: string }> = [];
      const proposal = { cell: 'D', row: 'R', text: 'row', scene: 'fleet/example', parts: [{ text: 'part', patch: 'patch' }] };
      const result = { record: { cell: 'D', row: 'R', part: 'part', scene: proposal.scene, rowHash: 'hash', patch: 'patch', sceneFiles: {}, productFiles: {}, without: 'red' }, reason: '', withRunId: 'one', withoutRunId: 'two' };
      Object.assign(c.carry, { look: () => ({ out: [], keep: [{ envelope: id, head }], without: [], ended: false, quiet: 0 }), keep: () => ({ ok: true }),
        put: (_h: string, _d: string, name: string, value: { head: string; no?: string }) => { if (name === `kept/${id}.json`) answers.push(value); return true; },
        lendCheck: async (_id: string, without: string[]) => { host = `check-${starts}`; assert.ok(!without.includes(host)); return [{ seat: host, epoch: 1, places: 1 }]; },
        hostOf: (seat: string) => seat, back: async () => { returned++; }, measured: () => ({ envelope: id, head, whole: ['D'], left: [], proposals: [proposal], results: [result] }),
        startCheck: () => { starts++; if (starts === 4) throw new Error('transport failed'); return true; }, readCheck: () => null, machineEnded: (h: string) => gone && h === host, saveProposals: () => true });
      await carryOnce(c.book, c.carry); head = 'e'.repeat(40); await carryOnce(c.book, c.carry);
      assert.equal(starts, 2); assert.equal(returned, 1); assert.equal(answers.length, 0);
      c.w.now += 151 * 60_000; await carryOnce(c.book, c.carry); gone = true; await carryOnce(c.book, c.carry);
      assert.equal(starts, 4); assert.equal(returned, 4); assert.equal(answers.at(-1)?.head, head); assert.equal(answers.at(-1)?.no, 'the sample could not be measured');
      ctx.recorder.event('grid.check', { case: 'new head and bounded retry' });
    });
    return errors.length ? { ok: false as const, reason: 'HQ did not independently check the piece', diff: errors.join('; ').replace(/\s+/gu, ' ').slice(0, 1800) } : { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'HQ did not independently check the piece', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
