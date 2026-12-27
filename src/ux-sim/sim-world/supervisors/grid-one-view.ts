// GRID-ONE-VIEW: the real run-table reads independent HQ grid books.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { join } from 'node:path';
import { readGridRunTable as readRunTable } from '../../../kit/run-table/grids.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { envelope } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';
import { chunkOf } from '../fleet/grid-borrows.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-ONE-VIEW', title: 'Grid books and unreadable neighbours on the run table',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'grid'); mkdirSync(dir, { recursive: true });
    const done = envelope({ do: 'Finished work' }), stuck = envelope({ do: 'Blocked work' }), active = envelope({ do: 'Running work' }), local = envelope({ do: 'Local work' }), waiting = envelope({ do: 'Waiting work' }), unknown = envelope({ do: 'Unobserved work' });
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ batch: 'a', captain: 'captain-a', chunk: { envelopes: [done, stuck, active, local, waiting, unknown] }, running: { job: { job: { pieces: [envelopeId(active)] } } }, rows: [{ envelope: envelopeId(done), settled: 'taken' }, { envelope: envelopeId(stuck), settled: 'stuck', why: 'no seat' }, { envelope: envelopeId(local), settled: 'unread', view: 'running', why: 'a body is running on the captain' }, { envelope: envelopeId(waiting), settled: 'unread', view: 'waiting', why: 'waiting for a body or an available seat' }] }));
    writeFileSync(join(dir, 'broken.json'), '{broken');
    writeFileSync(join(dir, 'c.json'), JSON.stringify({ batch: 'c', captain: 'captain-c', chunk: { envelopes: [done, stuck, active, waiting] }, running: { job: { job: { pieces: [envelopeId(active)] } } }, rows: [{ envelope: envelopeId(done), settled: 'taken' }, { envelope: envelopeId(stuck), settled: 'stuck', why: 'no seat' }, { envelope: envelopeId(waiting), settled: 'unread', view: 'waiting', why: 'waiting for a body or an available seat' }], endMinutes: { '1': 7 } }));
    writeFileSync(join(dir, 'z.json'), JSON.stringify({ batch: 'z', captain: 'captain-z', chunk: { envelopes: [] }, running: {} }));
    const page = readRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'), { endedMs: 1, quietMs: 1, lateMs: 1, walksMs: 1 });
    assert.deepEqual(page.grids.grids.map(g => g.captain), ['captain-a', 'captain-c', 'captain-z'], 'readable captains survive a broken neighbouring book');
    assert.deepEqual(page.grids.grids.map(g => [g.captain, g.pieces.map(p => [p.work, p.state, p.why]), g.minutes, g.unread]), [
      ['captain-a', [['Finished work', 'done', null], ['Blocked work', 'stuck', 'no seat'], ['Running work', 'running', null], ['Local work', 'running', 'a body is running on the captain'], ['Waiting work', 'waiting', 'waiting for a body or an available seat'], ['Unobserved work', 'unknown', null]], null, ['minutes could not be read for every captain turn', 'money could not be read from attributable receipts']],
      ['captain-c', [['Finished work', 'done', null], ['Blocked work', 'stuck', 'no seat'], ['Running work', 'running', null], ['Waiting work', 'waiting', 'waiting for a body or an available seat']], 7, ['money could not be read from attributable receipts']],
      ['captain-z', [], null, ['captain receipts could not be read', 'minutes could not be read for every captain turn', 'money could not be read from attributable receipts']],
    ], 'each readable captain shows its work, recorded minutes, and unread portions');
    assert.deepEqual(page.grids.grids[0]!.pieces.map(p => [p.work, p.state, p.why]), [['Finished work', 'done', null], ['Blocked work', 'stuck', 'no seat'], ['Running work', 'running', null], ['Local work', 'running', 'a body is running on the captain'], ['Waiting work', 'waiting', 'waiting for a body or an available seat'], ['Unobserved work', 'unknown', null]], 'receipt, waiting and running states and reasons are shown without inventing unknown work');
    assert.match(page.grids.unread[0]!, /broken\.json could not be read/, 'broken book is named');
    assert.ok(page.grids.grids[2]!.unread.includes('captain receipts could not be read'), 'missing receipts are named');
    assert.equal(page.grids.grids[0]!.minutes, null, 'missing minutes are not zero');
    assert.ok(page.grids.grids[0]!.unread.includes('minutes could not be read for every captain turn'), 'missing minutes are named');
    assert.ok(page.grids.grids[0]!.unread.includes('money could not be read from attributable receipts'), 'missing money is named');
    // Drive the captain itself: its real receipt rows are what HQ puts on the page.
    const repo = join(ctx.universeRoot, 'repo'), captainDir = join(ctx.universeRoot, 'captain');
    mkdirSync(repo, { recursive: true }); mkdirSync(captainDir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q'); git('commit', '--allow-empty', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const one = envelope({ do: 'Captain local work', skills: [], write: ['one.ts'] });
    const chunk = { batch: 'live', captain: 'live-captain', base, places: 1, tries: 1, envelopes: [one] };
    writeFileSync(join(captainDir, 'chunk.json'), JSON.stringify(chunk));
    writeFileSync(join(captainDir, 'lease.json'), JSON.stringify({ batch: 'live', captain: 'live-captain', until: 999999 }));
    let saw = false;
    await captainHere(captainDir, repo, { now: () => 1, see: async () => new Map(), batch: async goal => {
      const rows = readFileSync(join(captainDir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.ok(rows.some(r => r.view === 'waiting' && r.why === 'waiting for a body or an available seat'), 'captain records waiting before placement');
      writeFileSync(join(dir, 'live.json'), JSON.stringify({ batch: 'live', captain: 'live-captain', chunk, running: {}, rows }));
      const live = readRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'), { endedMs: 1, quietMs: 1, lateMs: 1, walksMs: 1 }).grids.grids.find(g => g.captain === 'live-captain');
      assert.deepEqual(live?.pieces.map(p => [p.state, p.why]), [['running', 'a body is running on the captain']], 'captain local running work reaches the page');
      saw = true;
      return [{ id: goal.id, state: 'failed', summary: 'body failed' }];
    } });
    assert.equal(saw, true, 'the captain placed the work');
    writeFileSync(join(dir, 'partial.json'), JSON.stringify({ batch: 'partial', captain: 'partial', chunk: { envelopes: [] }, running: {}, rows: [], turn: 2, endMinutes: { '1': 7 } }));
    const partial = readRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'), { endedMs: 1, quietMs: 1, lateMs: 1, walksMs: 1 }).grids.grids.find(g => g.batch === 'partial');
    assert.equal(partial?.minutes, null, 'an incomplete set of captain receipts has no total');
    assert.ok(partial?.unread.includes('minutes could not be read for every captain turn'));
    const carried = await chunkOf(ctx.universeRoot, 'minutes', { pieces: 1, want: 0, hosts: 1 });
    await carried.run(); await carried.tick();
    await carried.tick();
    assert.deepEqual(carried.book.endMinutes, { '1': 1 }, 'repeated carry rounds do not duplicate captain minutes');
    writeFileSync(join(dir, 'minutes.json'), JSON.stringify(carried.book));
    const measured = readRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'), { endedMs: 1, quietMs: 1, lateMs: 1, walksMs: 1 }).grids.grids.find(g => g.batch === 'fc-minutes');
    assert.equal(measured?.minutes, 1, 'minutes travel from the captain end receipt through HQ to the page');
    assert.ok(measured?.unread.includes('money could not be read from attributable receipts'), 'unattributed money stays unread');
    return { ok: true as const };
  },
}];
