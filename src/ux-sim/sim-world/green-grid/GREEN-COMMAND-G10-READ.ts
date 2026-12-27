// The real reader at a small HQ: a real repository, real stamps, holds, lists and a judge's last look. Each source is broken once.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { activeHolds, addHold, readHolds } from '../../../hold-ledger/hold-ledger.js';
import { chunkCells } from '../../../kit/grid/green-state.js';
import { readGreenState, type BoardCell, type GreenSources } from '../../../kit/grid/green-state-live.js';
import { defaultGraphsDir } from '../../../self-implement/graphs-dir.js';
import { currentHashes, rowTextHash, writeUndoStore } from '../../../kit/undo-records/store.js';
import { scenario } from './command-fixtures.js';

const claim = (id: string): string => `The door of ${id} opens`;
const boardCell = (id: string, scene = `fleet/${id}`): BoardCell => ({ id, status: 'yellow', evidence: 'landed #1001', contract: { contract: 'goal-contract@1', goal: id, sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: claim(id), security4: 'none', proof: { kind: 'sim', ref: scene, status: 'new' } }], edges: [], edges_none_reason: 'made up for this scene', universe: [{ id: 'U1', universe: 'test', event: `Somebody rings at ${id}`, proof: { kind: 'sim', ref: scene, status: 'new' } }] } });
const SCENE = 'src/ux-sim/sim-world/fleet/door.ts', PRODUCT = 'src/kit/door/open.ts';

export const simWorldScenarios = scenario('GREEN-COMMAND-G10-READ', () => {
  const home = mkdtempSync(join(tmpdir(), 'green-read-')), repo = join(home, 'repo'), stateRoot = join(home, 'state'), stampRoot = join(stateRoot, 'nexus');
  const git = (...a: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { encoding: 'utf8' }).trim();
  const put = (at: string, text: string): string => { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); return at; };
  try {
    mkdirSync(repo); git('init', '-q'); const names = ['FIND', 'PROVEN', 'STALE', 'WEAK', 'LIST'];
    put(join(repo, PRODUCT), 'export const open = () => true;\n'); put(join(repo, SCENE), 'export const simWorldScenarios = [];\n');
    for (const n of names) put(join(repo, `src/ux-sim/worlds/packs/fleet/${n}.yaml`), `schema: 1\nworld: fleet\nscenarios:\n  - id: ${n}\n    module: ${SCENE}\n`);
    git('add', '-A'); git('commit', '-qm', 'The door (#1001)'); const main = git('rev-parse', 'HEAD');
    const record = (cell: string, without: 'red' | 'green', change = false) => { const h = currentHashes(repo, main, `fleet/${cell}`, [PRODUCT]); return { cell, row: 'C1', part: 'it opens', rowHash: rowTextHash(claim(cell)), scene: `fleet/${cell}`, ...h, ...(change ? { productFiles: { [PRODUCT]: 'another text' } } : {}), commit: main, patch: 'p', firstRedLine: 'red', greenSeeds: [1, 2, 3, 4, 5], without, server: 's', time: '2026-12-24T00:00:00Z' }; };
    const stamps = () => { rmSync(join(stampRoot, 'undo-records'), { recursive: true, force: true }); writeUndoStore(stampRoot, [], [record('PROVEN', 'red'), record('STALE', 'red', true), record('WEAK', 'green')]); };
    stamps();
    const list = (cell: string) => JSON.stringify({ cell, rows: [['C1', claim(cell)], ['U1', `Somebody rings at ${cell}`]], parts: [{ row: 'C1', part: 'it opens', kind: 'promise', event: 'e', expect: 'x' }], written_by: 'a', second_reader: 'b', at: 't', sha256: '' });
    const locked = put(join(home, 'lists.jsonl'), `${[...names.filter(n => n !== 'LIST'), 'LAND', 'NOWHERE'].map(list).join('\n')}\n`), prs = put(join(home, 'prs.json'), JSON.stringify([{ number: 42, files: ['src/ux-sim/worlds/packs/fleet/LAND.yaml'] }]));
    put(join(stateRoot, 'loop-agents/judge-butler/last-tick.json'), JSON.stringify({ notSigned: [{ cell: 'PROVEN', why: 'no focused receipt' }] }));
    const s: GreenSources = { repo, main, stateRoot, stampRoot, memory: join(home, 'memory'), board: () => [...names, 'LAND', 'NOWHERE'].map(n => boardCell(n)), locked, prs, prsMaxMs: 3_600_000 }, now = Date.now(), step = { step: 1, chunks: 1, cells: 5, hqLoad: 1 }, free = { running: [], measuring: [], make: (cells: readonly string[]) => ({ cells, omitted: [] }) };
    const look = (x: Partial<GreenSources> = {}) => readGreenState({ ...s, ...x }, now), of = (x: Partial<GreenSources> = {}) => Object.fromEntries(look(x).cells.map(c => [c.cell, c.branch]));
    assert.deepEqual(of(), { FIND: 'find-lines', PROVEN: 'receipt', STALE: 'stale-stamp', WEAK: 'fix-scene', LIST: 'write-list', LAND: 'landing', NOWHERE: 'new-scene' }, 'every source is read');
    assert.equal(look().cells[0]!.organ, 'src/kit/door', 'the organ comes from the pull request'); assert.deepEqual(chunkCells(look(), step, free).chunks[0]?.cells, ['LIST'], 'a list first'); assert.deepEqual(chunkCells(look(), step, { ...free, last: 'write-list' }).chunks[0]?.cells, ['FIND']);
    // A second seal of the same contract with other parts: the reader stays with the seal the measuring uses, so the stamps still count.
    appendFileSync(locked, `${list('PROVEN').replace('"it opens"', '"it opens twice"')}\n`); assert.equal(of().PROVEN, 'receipt', 'the last line of a cell is not its list');
    // The open pull requests decide about their own cells only.
    assert.equal(of({ prs: join(home, 'nothing') }).LAND, 'waits'); assert.equal(chunkCells(look({ prs: join(home, 'nothing') }), step, free).chunks.length, 1, 'no pull requests: the others go on');
    const stopped = (x: Partial<GreenSources>, name: string): void => { const got = chunkCells(look(x), step, free); assert.equal(got.chunks.length, 0, `${name}: no new chunk`); assert.ok(got.left[0]!.why.includes(name), `the line says «${name}»: ${got.left[0]!.why}`); };
    stopped({ board: () => { throw new Error('closed'); } }, 'the board'); stopped({ board: () => [] }, 'the board'); stopped({ locked: join(home, 'nothing') }, 'the part lists'); stopped({ stampRoot: join(home, 'nothing') }, 'the stamps (no stamp was ever made here'); stopped({ repo: home }, 'the scenes on main');
    // Two holds of the judge's signature: the one that speaks of a real device needs a person, the other one changes nothing.
    const held = (id: string, reason: string) => addHold(stateRoot, { owner: 'JUD', cells: [id], reason, unlock: 'stamped', stops: 'signature', by: 'JUD' }, { fact: null });
    held('FIND', '실기기에서 한 번 봐야 함'); held('WEAK', '도장이 아직 없음'); const people = look(); assert.deepEqual(people.cells.filter(c => c.branch === 'person').map(c => c.cell), ['FIND']); assert.equal(chunkCells(people, step, free).chunks.flatMap(c => c.cells).includes('FIND'), false, 'a captain never gets it');
    // Holds without that mark: one that only waits for a measurement leaves the cell where it stands; the same one that names money, another reason, and a second hold on the cell need a person.
    const { holds_measure: measures } = parse(readFileSync(join(defaultGraphsDir(), 'policies/green-command.yaml'), 'utf8')) as { holds_measure: string[] }; assert.ok(measures.length > 0);
    const plainHold = (id: string, reason: string) => addHold(stateRoot, { owner: 'OP', cells: [id], reason, unlock: 'measured', by: 'OP' }, { fact: null }), wait = 'Three signatures were wrong. No green signature without an undo record.';
    for (const [id, reason] of [['PROVEN', wait], ['STALE', `${wait} It pays money.`], ['LIST', 'its text must be written again'], ['LAND', wait], ['LAND', 'DIRECTOR reads this one']] as const) plainHold(id, reason);
    const waiting = of({ measures }); assert.deepEqual(waiting, { FIND: 'person', PROVEN: 'receipt', STALE: 'person', WEAK: 'fix-scene', LIST: 'person', LAND: 'person', NOWHERE: 'new-scene' }); assert.equal(of().PROVEN, 'person', 'without the words every hold is a person');
    assert.equal(activeHolds(readHolds(stateRoot, new Date(now)), new Date(now)).filter(h => h.cells.includes('PROVEN')).length, 1, 'the hold on the signature stands as before');
    rmSync(join(stateRoot, 'hold-ledger'), { recursive: true, force: true });
    const holds = put(join(stateRoot, 'hold-ledger/events.jsonl'), 'half a ho'); stopped({}, 'the holds'); rmSync(holds); assert.equal(chunkCells(look(), step, free).chunks.length, 1, 'it goes on when the holds can be read again');
    appendFileSync(join(stampRoot, 'undo-records/records.jsonl'), 'half a li'); stopped({}, 'the stamps'); assert.doesNotMatch(chunkCells(look(), step, free).left[0]!.why, /ever made/u, 'a store that cannot be read is not called a first start');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
