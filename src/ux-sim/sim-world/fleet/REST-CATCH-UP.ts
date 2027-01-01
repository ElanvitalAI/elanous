// REST-CATCH-UP. 12-30: 89 goals had ended as done though their own scenes said «partial», before HQ read the scenes of a head. Real: the harvest, its
// chores outside the turn, the ledger and the notes it writes. Synthetic: the ended goals, the board and the list DIRECTOR puts down.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { CATCH_UP_FILE } from '../../../kit/fleet-conductor/rest-catch-up.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const HEAD = 'a'.repeat(40), many = Array.from({ length: 12 }, (_, i) => `ENDED-EARLY-${String.fromCharCode(65 + i)}`);
/** What must be passed over, and the word its reason has to hold. */
const PASS: Record<string, string> = { 'RUNS-AGAIN': 'is placed again', 'ENDED-ELSEWHERE': 'another head', 'NAMED-ITS-REST': 'named already', 'HAS-A-CELL': 'HAS-A-CELL-REST-OPEN goes on', 'HAS-A-BODY': 'HAS-A-BODY-REST-C2 goes on' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REST-CATCH-UP', title: 'Goals that ended before their scenes were read get what is open written into their cell, ten a round, and none that has a next body already',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), file = join(dir, CATCH_UP_FILE), at = new Date('2026-12-30T12:00:00Z'), made: { id: string }[] = [], ids = [...Object.keys(PASS), ...many]; mkdirSync(dir, { recursive: true });
    const board = new Map([...ids, 'HAS-A-CELL-REST-OPEN'].map(id => [id, 'yellow']));
    const ports = { boards: () => ['9.9.9'], boardList: () => [], boardSet: () => true, throughput: () => ({ lands: 9, target: 30 }), hosts: () => ['one'], preemptible: () => true, brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'sim' }),
      pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => ({ state: 'running' }), mail: () => true, prView: () => null, prReady: () => false, crossStatus: () => board, mainSubjectsRead: () => [], mainScenes: () => new Map(), readBatch: () => null,
      pieceNote: (fits: (c: { id: string }) => boolean) => { const id = [...board.keys()].find(x => fits({ id: x })) ?? null; if (id) made.push({ id }); return id; }, cellAdd: (c: { id: string }) => { throw new Error(`a cell of its own: ${c.id}`); } } as unknown as ConductorPorts;
    const deps: ConductorDeps = { dir, now: at, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot), ports, runId: 'sim' }, rest = (id: string) => `REST: REMAINING — C1: ${id} meets its done-when (not-done: its scene fleet/${id} says «Partial: the list opens.»)`;
    const goal = (id: string, more: Record<string, unknown> = {}) => ({ id, version: '9.9.9', kind: 'implement', world: 'fleet', priority: 'P1', title: id, done: 'd', route: 'goal', why: '', status: 'done', attempts: 0, at: at.toISOString(), triedHosts: [], goal: 'Do it.', contract: simCellContract(id), pr: 7, ship: { host: 'one', branch: `capsule/${id}`, tries: 0, head: HEAD }, ...more });
    const goals = Object.fromEntries(ids.map(id => [id, goal(id)])) as Record<string, unknown>;
    goals['RUNS-AGAIN'] = goal('RUNS-AGAIN', { status: 'placed' }); goals['NAMED-ITS-REST'] = goal('NAMED-ITS-REST', { restRegistered: 'REST: X — C1: x (not-done: y)' }); goals['HAS-A-BODY-REST-C2'] = goal('HAS-A-BODY-REST-C2', { status: 'verified', pr: null, ship: undefined });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    writeFileSync(file, JSON.stringify({ rows: ids.map(id => ({ id, head: id === 'ENDED-ELSEWHERE' ? 'b'.repeat(40) : HEAD, rest: rest(id) })) }));
    const rounds: number[] = [], wrong: string[] = [];
    for (let i = 0; i < 4; i++) { await runConductorNode('harvest', deps); rounds.push(made.length); }
    if (JSON.stringify(rounds) !== '[10,12,12,12]') wrong.push(`notes after each round ${JSON.stringify(rounds)}, expected [10,12,12,12]`);
    const want = many.join(' '), got = made.map(c => c.id).sort().join(' '); if (got !== want) wrong.push(`notes ${got}`);
    if (existsSync(file)) wrong.push('the list is still there after the last row');
    const passed = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string; passed?: { id: string; why: string }[] }).filter(e => e.kind === 'rest-catch-up').flatMap(e => e.passed ?? []);
    for (const [id, word] of Object.entries(PASS)) if (!passed.find(p => p.id === id)?.why.includes(word)) wrong.push(`${id} was passed over with: ${passed.find(p => p.id === id)?.why ?? 'nothing said'}`);
    const after = readLedger(deps).goals; if (many.some(id => !after[id]?.rest || after[id]!.rest !== after[id]!.restRegistered)) wrong.push('a rest is not registered on its goal');
    ctx.recorder.event('rest-catch-up', { rounds, passed: passed.length });
    return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
  },
}];
