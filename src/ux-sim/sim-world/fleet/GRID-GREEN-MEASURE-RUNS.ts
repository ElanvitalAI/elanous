import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import { lockedHash, type LockedCell } from '../../../kit/grid/green-measure.js';
import { captainHere, type Chunk } from '../../../kit/grid/captain-live.js';
import { sceneRunner } from '../../../kit/undo-records/measure.js'; import { patch } from './GRID-GREEN-MEASURE.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-GREEN-MEASURE-RUNS', title: 'HQ makes a chunk from locked cells and landed board evidence', async run(ctx) {
  try {
    const root = join(ctx.universeRoot, 'chunk'), repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q'); mkdirSync(join(repo, 'src')); writeFileSync(join(repo, 'src/a.ts'), 'one\n'); git('add', '.'); git('commit', '-qm', 'base');
    writeFileSync(join(repo, 'src/a.ts'), 'two\n'); git('add', '.'); git('commit', '-qm', 'change (#101)'); const base = git('rev-parse', 'HEAD');
    const cell: LockedCell = { cell: 'A', rows: [['R', 'A row']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'event', expect: 'expect' }], written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' }; cell.sha256 = lockedHash(cell);
    const file = (name: string, value: unknown) => { const path = join(root, name); writeFileSync(path, JSON.stringify(value)); return path; };
    const locked = file('locked.json', [cell]), cells = file('cells.json', ['A', 'busy', 'unknown']), busy = file('busy.json', ['busy']), out = join(root, 'chunk.json');
    let printed: any;
    const fleet = new Command('fleet'); registerFleetUnion(fleet, { root: () => root, execute: liveUnionImplementation, print: value => { printed = value; }, green: { repo, stateRoot: join(root, 'state'), evidenceOf: name => name === 'A' ? 'landed #101' : undefined } });
    await fleet.parseAsync(['union', 'measure-chunk', '--locked', locked, '--cells', cells, '--busy', busy, '--base', base, '--places', '2', '--batch', 'batch', '--captain', 'captain', '--out', out], { from: 'user' });
    const chunk = JSON.parse(readFileSync(out, 'utf8')) as Chunk;
    assert.equal(chunk.envelopes.length, 1); assert.deepEqual(chunk.envelopes[0]?.measurement?.locked.map(c => c.cell), ['A']);
    assert.equal(chunk.envelopes[0]?.measurement?.patches.A?.length, 1);
    assert.deepEqual(printed.omitted, [{ cell: 'busy', reason: 'being measured' }, { cell: 'unknown', reason: 'missing locked row' }]);
    mkdirSync(join(repo, 'src/ux-sim'), { recursive: true }); writeFileSync(join(repo, 'src/ux-sim/green-measure-proposal.json'), JSON.stringify({ rows: [], missing: [{ cell: 'A', row: 'R', part: 'P', reason: 'no scene' }] }));
    git('add', '.'); git('commit', '-qm', 'body'); const head = git('rev-parse', 'HEAD'), id = envelopeId(chunk.envelopes[0]!);
    writeFileSync(join(root, 'lease.json'), JSON.stringify({ batch: chunk.batch, captain: chunk.captain, until: Date.now() + 600000 })); let calls = 0;
    const result = await captainHere(root, repo, { now: Date.now, see: async () => new Map(), batch: async goal => { calls++; return [{ id: goal.id, state: 'done', summary: `CAPSULE_SHIP job branch=piece head=${head}\nGRID_RECEIPT ${id}\nD1 proven done\nGRID_END` }]; } });
    assert.equal(calls, 2); assert.equal(result.stuck, 1); assert.match(readFileSync(join(root, 'receipts.jsonl'), 'utf8'), /no scene/);
    const live = join(root, 'live'), liveRepo = join(live, 'repo'); mkdirSync(live); execFileSync('git', ['clone', '--shared', '--quiet', process.cwd(), liveRepo]);
    const lg = (...args: string[]) => execFileSync('git', ['-C', liveRepo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
    const start = lg('rev-parse', 'HEAD'), e = { ...chunk.envelopes[0]!, measurement: { ...chunk.envelopes[0]!.measurement!, patches: {} } }, liveChunk = { ...chunk, base: start, envelopes: [e] }, liveId = envelopeId(e);
    writeFileSync(join(live, 'chunk.json'), JSON.stringify(liveChunk)); writeFileSync(join(live, 'lease.json'), JSON.stringify({ batch: chunk.batch, captain: chunk.captain, until: Date.now() + 500000 }));
    writeFileSync(join(liveRepo, 'src/ux-sim/green-measure-proposal.json'), JSON.stringify({ rows: [{ cell: 'A', row: 'R', text: 'A row', scene: 'fleet/GRID-PIECE-WITHOUT-CODE', parts: [{ text: 'P', patch }] }], missing: [] })); lg('add', 'src/ux-sim/green-measure-proposal.json'); lg('commit', '-qm', 'body'); const liveHead = lg('rev-parse', 'HEAD');
    await captainHere(live, liveRepo, { now: Date.now, see: async () => new Map(), measurement: { run: sceneRunner(join(process.cwd(), 'node_modules')) }, batch: async goal => [{ id: goal.id, state: 'done', summary: `CAPSULE_SHIP job branch=piece head=${liveHead}\nGRID_RECEIPT ${liveId}\nD1 proven done\nGRID_END` }] });
    const receipt = readFileSync(join(live, 'receipts.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).find(row => row.settled === 'measured'); assert.deepEqual(receipt?.whole, ['A']); assert.equal(JSON.parse(readFileSync(join(live, 'measured', `${receipt.head}.json`), 'utf8')).results[0]?.record.without, 'red');
    ctx.recorder.event('grid.chunk', { cells: printed.cells, pieces: chunk.envelopes.length }); return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the command did not make the chunk', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
