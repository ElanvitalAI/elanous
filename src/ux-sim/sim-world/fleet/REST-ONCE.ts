// REST-ONCE — 12-23~12-30: a cell left a piece, the piece left a piece, and 137 cells with two or more REST in the name took 305 bodies. Real: the
// names of three such families, the harvest with its second turn, the checklist, the reader of candidates, the open-pull-request check, the text of
// a new pull request and the judge. Synthetic: the bodies' last words, the server, the time and what main has.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { planTick, runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { emptyState, fileMemory } from '../../../judge-butler/memory.js';
import { openPrCellMap } from '../../../kit/cell-busy/index.js';
import { openPieces } from '../../../kit/fleet-conductor/split-harvest.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import type { EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { buildShipInput, loadFleetConductorPolicy, nodeRead, notePiece, readLedger, runConductorNode, takeShipTickets, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { addItem, judgeCellInput, listChecklist } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap, moveMany } from '../../../release-loop/feature-store.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const V = '9.9.23', ROLES = 'HOST-ROLES-ONE-SOURCE', COUNT = 'HOST-LITERAL-COUNT-METRIC', CANARY = 'CANARY-HOST-TAKES-NO-TESTS', OWN = 'GH-SECOND-REST-BUCKET';
const DEEP = `${ROLES}-REST-REMAINING-REST-REMAINING-REST-C1-REST-REMAINING-REST-PREDECESSOR-SCOPE`;
const contractOf = (id: string) => { const c = simCellContract(id); return { ...c, core: [{ ...c.core[0]!, id: 'C1', claim: `${id} is said once` }, { ...c.core[0]!, id: 'C2', claim: `${id} pays no money twice` }] }; };
const left = (id: string, one: string, two: string): string => `DONE_CONDITION C1 ${one}\nDONE_CONDITION C2 ${two}\nCHILD_RESULT ${id} pr=77001 head=${'b'.repeat(40)} expect=green`;

/** HQ with a real board: `cells` stand on it, `goal` was worked on by a body that ended with `summary`, `scenes` are green on main. */
async function hq(root: string, cells: readonly string[], ended: readonly { goal: string; summary: string }[], scenes: readonly string[] = [], before: () => void = () => {}, post: (text: string) => boolean = () => true, contract: (id: string) => GoalContract = contractOf, world: { /** how often the board changes under the note */ clash: number; /** letters that are out already */ out: readonly string[] } = { clash: 0, out: [] }) {
  const prev = getElanousConfigDirOverride(), from = getElanousConfigDirOverrideSource(); setElanousConfigDir(root);
  try {
    for (const id of cells) addItem(V, { id, title: id, priority: 'P1', dispatchKind: 'code', doneCriterion: `${id} done`, contract: contract(id) });
    before();
    const dir = join(root, 'loop-agents', 'fleet-conductor'), at = new Date(), mails: string[] = [], made: EdgeCell[] = []; mkdirSync(dir, { recursive: true });
    const items = () => listChecklist(V).items, events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const ports = { boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardSet: () => true, boardList: () => items().map(x => ({ ...x, ...(x.contract ? { contract: x.contract } : {}) })), mail: (key: string, _f: string, _t: string, text: string, accept?: boolean) => { if (world.out.includes(key)) return accept === true; if (!post(text)) return false; mails.push(text); return true; },
      hosts: () => ['sim-host'], preemptible: () => true, brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'ok' }), pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
      cellAdd: (c: EdgeCell) => { if (crossVersionStatusMap().has(c.id)) return 'exists'; made.push(c); addItem(V, { id: c.id, title: c.title, priority: c.priority as 'P1', doneCriterion: c.done, dispatchKind: c.kind ?? 'code', ...(c.kind ? {} : { contract: c.contract as GoalContract }), ...(c.body ? { body: c.body } : {}), source: c.source }); return 'added'; },
      pieceNote: (...asked: Parameters<typeof notePiece>) => { if (world.clash > 0) { world.clash--; throw new Error('the cell changed'); } return notePiece(...asked); }, boardPredecessors: () => true, readBatch: (_h: string, b: string) => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: ended.filter(e => `b-${e.goal}` === b).map(e => ({ id: e.goal, workerId: 'w', left: [], state: 'done', summary: e.summary })) }),
      prView: () => null, prReady: () => false, crossStatus: () => crossVersionStatusMap(), mainSubjectsRead: () => [], mainScenes: () => new Map(scenes.map(s => [s.toLowerCase(), `fleet/${s}`])), shipToHq: () => ({ ok: false, detail: 'sim' }) } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy(), d = (): ConductorDeps => ({ dir, now: at, policy, ports, runId: 'sim' });
    for (const e of ended) {   // one body after the other, as they came in
      const l = JSON.parse((() => { try { return readFileSync(join(dir, 'ledger.json'), 'utf8'); } catch { return '{"pregates":{},"goals":{},"batches":{}}'; } })()) as { goals: Record<string, unknown>; batches: Record<string, unknown> };
      l.goals[e.goal] = { id: e.goal, version: V, kind: 'implement', world: 'fleet', priority: 'P1', title: `${e.goal.split('-REST-').at(-1)}: remaining piece of a cell`, done: 'd', route: 'goal', why: '', status: 'placed', attempts: 0, at: at.toISOString(), triedHosts: [], goal: 'Do it.', contract: contract(e.goal), batch: `b-${e.goal}`, host: 'far' };
      l.batches[`b-${e.goal}`] = { id: `b-${e.goal}`, host: 'far', goals: [e.goal], at: at.toISOString(), state: 'placed', account: null, executionPath: 'subagent', hostClass: 'fixed' };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
      for (let round = 0; round < 3; round++) await runConductorNode('harvest', d());   // the later rounds must not ask again
    }
    const offered = async (): Promise<string[]> => { for (const f of ['conductor.lock', 'candidates.json']) rmSync(join(dir, f), { force: true }); await nodeRead(d()); return (JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[] }).candidates.map(c => c.id); };
    return { ids: items().map(x => x.id).filter(id => !cells.includes(id)), items: items(), mails, made, offered: await offered(), events: events(), rest: readLedger({ dir }).goals, d: d() };
  } finally { if (prev && from) setElanousConfigDir(prev, from); else resetElanousConfigDir(); }
}
const scene = (id: string, title: string, body: (root: string) => Promise<unknown>): SimWorldScenario => ({ id: `REST-ONCE${id}`, title, async run(ctx) {
  try { ctx.recorder.event('rest-once', { seen: JSON.stringify(await body(ctx.universeRoot) ?? null) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the rest did not come to an end', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('', 'What a body leaves open is one list in its own cell, and what the next body leaves is a question, not a body', async root => {
    const open = `${COUNT}-REST-OPEN`, asks = 'why does the work leave the same thing open again';
    const w = await hq(join(root, 'first'), [COUNT], [{ goal: COUNT, summary: left(COUNT, 'not-measured nobody looked', 'not-done half of it') }]);
    const cell = w.items.find(x => x.id === COUNT)!;
    assert.deepEqual([w.ids, w.mails, cell.contract!.core.map(c => [c.claim, c.proof.ref])], [[], [], [[`${COUNT} is said once`, `fleet/${COUNT}-C1`], [`${COUNT} pays no money twice`, `fleet/${COUNT}-C2`]]]);
    assert.equal(cell.body, `Open after ${COUNT}, for the next body: ${COUNT} is said once (not-measured: nobody looked) · ${COUNT} pays no money twice (not-done: half of it)`);
    // An open cell of before 12-31 was worked on and leaves the same open: one question in the first cell, one letter, and nothing a body could take.
    const first = (x: Awaited<ReturnType<typeof hq>>) => x.items.find(i => i.id === COUNT)!, asked = (x: Awaited<ReturnType<typeof hq>>) => (first(x).body ?? '').split('\n').filter(l => l.startsWith(`Question after ${open}: ${asks}`)).length;
    const again = await hq(join(root, 'again'), [COUNT, open], [{ goal: open, summary: left(open, 'not-measured nobody looked', 'proven a test') }]);
    assert.deepEqual([again.ids, asked(again), again.offered.includes(open), again.mails.filter(m => m.includes(asks)).length], [[], 1, false, 1]);
    assert.equal(again.rest[open]!.rest, again.rest[open]!.restRegistered);
    // The letter about it is lost once: it goes out in the next round, and once only.
    let lost = 0; const late = await hq(join(root, 'late'), [COUNT, open], [{ goal: open, summary: left(open, 'not-measured nobody looked', 'proven a test') }], [], () => {}, text => !text.includes(asks) || lost++ > 0);
    assert.deepEqual([late.ids, asked(late), late.mails.filter(m => m.includes(asks)).length, lost], [[], 1, 1, 2]);
    // The board changes in the very round that would send it again: that is no answer, so the letter about the question still goes out.
    const world = { clash: 0, out: [] as string[] }; let gone = false;
    const clash = await hq(join(root, 'clash'), [COUNT, open], [{ goal: open, summary: left(open, 'not-measured nobody looked', 'proven a test') }], [], () => {}, text => { if (gone || !text.includes(asks)) return true; gone = true; world.clash = 1; return false; }, contractOf, world);
    assert.deepEqual([clash.ids, asked(clash), clash.mails.length, clash.mails.filter(m => m.includes(asks)).length, world.clash], [[], 1, 1, 1, 0], JSON.stringify(clash.mails));
    // The letter was out, and HQ stopped before it wrote that down: it counts as sent, and the piece does not come back every round.
    const cut = await hq(join(root, 'cut'), [COUNT, open], [{ goal: open, summary: left(open, 'not-measured nobody looked', 'proven a test') }], [], () => {}, () => true, contractOf, { clash: 0, out: [`fleet-rest-why:${COUNT}`] });
    assert.deepEqual([cut.mails, cut.rest[open]!.restRegistered === cut.rest[open]!.rest && !!cut.rest[open]!.rest], [[], true]);
  }),
  scene('-REAL-NAMES', 'The deep names of 12-30 come back to their first cell, and a cell with REST in its own name is a first cell', async root => {
    const body = (x: Awaited<ReturnType<typeof hq>>, id: string) => x.items.find(i => i.id === id)!.body ?? '';
    const deep = await hq(join(root, 'deep'), [ROLES, DEEP], [{ goal: DEEP, summary: left(DEEP, 'not-measured the scope is not known', 'proven a test') }]);
    assert.deepEqual([deep.ids, body(deep, ROLES).startsWith(`Question after ${DEEP}: `)], [[], true]);
    const own = await hq(join(root, 'own'), [OWN], [{ goal: OWN, summary: left(OWN, 'not-done x', 'proven a test') }]);
    assert.deepEqual([own.ids, body(own, OWN).startsWith(`Open after ${OWN}, for the next body: `)], [[], true]);
    // Two pieces of one family leave something open: no cell more, both stand in the first one, and one letter asks.
    const cells = [CANARY, `${CANARY}-REST-C1`, `${CANARY}-REST-C1-REST-REMAINING`], many = await hq(join(root, 'many'), cells, cells.slice(1).map(goal => ({ goal, summary: left(goal, 'not-measured all doors', 'proven a test') })));
    assert.deepEqual([many.ids, many.mails.length, cells.slice(1).map(id => body(many, CANARY).includes(`Question after ${id}: `))], [[], 1, [true, true]]);
  }),
  scene('-ONE-OPEN-CELL', 'A piece of before 12-31 that is open stays as it is; the new words go to the first cell', async root => {
    const piece = `${COUNT}-REST-C1`, w = await hq(root, [COUNT, piece], [{ goal: COUNT, summary: left(COUNT, 'not-done x', 'proven a test') }]), at = (id: string) => w.items.find(x => x.id === id)!;
    assert.deepEqual([w.ids, at(piece).body, at(piece).contract!.core.length, w.offered.includes(piece)], [[], undefined, 2, true]);
    assert.deepEqual(at(COUNT).contract!.core.map(r => [r.id, r.proof.ref]), [['C1', `fleet/${COUNT}-C1`], ['C2', `fleet/${COUNT}`]]);
  }),
  scene('-CELL-LEFT-THE-BOARD', 'A goal that waits for a server leaves the line when its cell goes to an archive board, and comes back with its cell', async root => {
    const w = await hq(root, [ROLES, COUNT], []), prev = getElanousConfigDirOverride(), from = getElanousConfigDirOverrideSource(); setElanousConfigDir(root);
    try {
      const goal = (id: string) => ({ id, version: V, kind: 'implement', world: 'fleet', priority: 'P1', title: id, done: 'd', route: 'goal', why: '', status: 'verified', attempts: 0, at: w.d.now.toISOString(), triedHosts: [], goal: 'Do it.', contract: contractOf(id) });
      writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { [ROLES]: goal(ROLES), [COUNT]: goal(COUNT), 'NEVER-A-CELL': goal('NEVER-A-CELL') }, batches: {} }));
      const line = async () => { for (const f of ['conductor.lock', 'candidates.json']) rmSync(join(w.d.dir, f), { force: true }); await nodeRead(w.d); return Object.keys(readLedger(w.d).goals).sort(); };
      const before = await line(); moveMany([COUNT], V, 'archive-rest', 'OP', undefined, undefined, 'read');
      const gone = await line(); moveMany([COUNT], 'archive-rest', V, 'OP', undefined, undefined, 'back'); await line();
      const back = (JSON.parse(readFileSync(join(w.d.dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[] }).candidates.map(c => c.id);
      assert.deepEqual([before, gone, back.includes(COUNT)], [[COUNT, ROLES, 'NEVER-A-CELL'].sort(), [ROLES, 'NEVER-A-CELL'].sort(), true]);
      // A board that was read and has no cell left is read too.
      writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { [ROLES]: goal(ROLES), 'NEVER-A-CELL': goal('NEVER-A-CELL') }, batches: {} })); moveMany([ROLES, COUNT], V, 'archive-rest', 'OP', undefined, undefined, 'all');
      assert.deepEqual(await line(), ['NEVER-A-CELL']);
    } finally { if (prev && from) setElanousConfigDir(prev, from); else resetElanousConfigDir(); }
  }),
  scene('-ON-MAIN', 'A piece whose own scene is green on main ends with it; one that is undone, or about money, stays open', async root => {
    // A row that is still open has a new scene; the others keep theirs.
    const open = (x: Awaited<ReturnType<typeof hq>>) => x.items[0]!.contract!.core.filter(c => c.proof.ref !== `fleet/${COUNT}`).map(c => c.claim);
    const both = await hq(join(root, 'both'), [COUNT], [{ goal: COUNT, summary: left(COUNT, 'not-measured the scene did not run', 'not-measured the scene did not run') }], [COUNT]);
    assert.deepEqual([open(both), both.events.filter(e => e.kind === 'rest-on-main').map(e => e.pieces)], [[`${COUNT} pays no money twice`], [[{ claim: `${COUNT} is said once`, scene: `fleet/${COUNT}` }]]]);
    const undone = await hq(join(root, 'undone'), [COUNT], [{ goal: COUNT, summary: left(COUNT, 'not-done the second warning is still there', 'proven a test') }], [COUNT]);
    assert.deepEqual(open(undone), [`${COUNT} is said once`]);
    const over = await hq(join(root, 'over'), [COUNT], [{ goal: COUNT, summary: left(COUNT, 'not-measured the scene did not run', 'proven a test') }], [COUNT]);
    assert.deepEqual([over.ids, over.mails, open(over)], [[], [], []]);
    // The same number with other words is another condition: the scene of the contract says nothing about it.
    const other = openPieces(`REST: REMAINING — C1: something else is said (not-measured: nobody looked); C1: ${COUNT}  is said once (not-measured: nobody looked)`, contractOf(COUNT), new Map([[COUNT.toLowerCase(), `fleet/${COUNT}`]]))!;
    assert.deepEqual([other.open.map(p => p.claim), other.onMain.length], [['something else is said'], 1]);
  }),
  scene('-OWN-PULL-REQUEST', 'The pull request of a piece names its cell, so the piece is not started again beside it', async root => {
    const piece = `${ROLES}-REST-C1`, w = await hq(root, [ROLES, piece], []);
    writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify({ pregates: {}, batches: {}, goals: { [piece]: { id: piece, version: V, kind: 'implement', world: 'fleet', priority: 'P1', title: `C1: remaining piece of ${ROLES}`, done: 'd', route: 'goal', why: '', status: 'ship', attempts: 0, at: w.d.now.toISOString(), triedHosts: [], goal: '# The remaining piece\n\nDo it.', contract: contractOf(piece), ship: { host: 'far', branch: 'capsule/x', tries: 0 } } } }));
    rmSync(join(w.d.dir, 'conductor.lock'), { force: true });   // the round that read the board is over
    const [job] = await takeShipTickets(w.d); assert.ok(job, 'no ship ticket');
    const built = buildShipInput(w.d, job!); assert.ok(built.ok, JSON.stringify(built));
    const map = openPrCellMap([{ number: 77002, title: built.input.title, body: built.input.body, state: 'OPEN' }]);
    assert.deepEqual([map.get(piece), map.get(ROLES)], [[77002], undefined]);
  }),
  scene('-REST-C1', 'A condition that joins a cell is a row the judge asks for: unmet it is not signed, met it is', async root => {
    // The cell has a scene on main. The condition that joins it gets a scene of its own (the next one in this file), so the first cannot pass for it.
    const first = 'REST-ONCE', piece = `${first}-REST-C1`, added = `${piece}-C2`, one = (id: string): GoalContract => { const c = simCellContract(id); return { ...c, core: [{ ...c.core[0]!, claim: `${id} is said once` }] }; };
    const w = await hq(join(root, 'hq'), [first, piece], [], [], () => { notePiece(c => c.id === piece, `Open after ${first}`, [{ claim: `${first} is said once` }]); }, () => true, one);
    const item = w.items.find(x => x.id === piece)!; assert.deepEqual([w.ids, item.contract!.core.map(r => r.proof.ref)], [[], [`fleet/${piece}`, `fleet/${added}`]]);
    const judge = async (name: string, passed: readonly string[]) => {
      const head = 'c'.repeat(40), pr = 77001, file = 'src/kit/fleet-conductor/split-harvest.ts', source = (path: string) => readFileSync(join(process.cwd(), path), 'utf8'); let signs = 0;
      let cell: CellIn = { ...judgeCellInput({ ...item, evidence: `#${pr} merged` }) };
      const facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [], binding: { declared: [piece], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true, receipt: { head, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } }]]);
      const summaries = passed.flatMap(s => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${s}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'fleet', scenario: s, engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));
      const ports: ButlerPorts = { memory: fileMemory(join(root, name)), merged: new Set([pr]), freshFacts: () => facts, readCell: () => cell, sign: (_id, evidence, _expected, attribution, commit) => commit(() => { signs++; cell = { ...cell, status: 'green', evidence, updatedBy: attribution.decidedBy }; }),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSummaries: () => summaries, simSourceAt: (_head, path) => source(path), doorHoldMs: 0,
        judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: [{ id: input.requirements[0]!.id, classification: 'must', fulfilled: true, evidenceIds: ['SCENE'], reason: [...sceneCheckLines(input.evidence[0]!.text, sceneModule('fleet', piece)!, head, pr, (_h, path) => source(path))][0] ?? '' }] }) };
      const r = await runTick({ now: new Date(), version: V, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      return { signs, status: cell.status, why: r.signRefused.map(x => x.why).join(' ') };
    };
    const unmet = await judge('unmet', [piece]), met = await judge('met', [piece, added]);
    assert.deepEqual([unmet.signs, unmet.status, met.signs, met.status], [0, 'yellow', 1, 'green'], JSON.stringify([unmet, met]));
  }),
  scene('-REST-C1-C2', 'A question cell of before 12-31 holds the piece that asks and its first cell; a sibling that meets its own conditions is signed', async root => {
    const asks = `${ROLES}-REST-C1`, sibling = `${ROLES}-REST-E1`, why = `${ROLES}-REST-WHY`, w = await hq(root, [ROLES, asks, sibling], [], [], () => { addItem(V, { id: why, title: 'why', priority: 'P1', dispatchKind: 'decision', doneCriterion: 'the cause is named', source: `rest of ${asks}` }); });
    assert.deepEqual(w.ids, [why]);
    const head = 'c'.repeat(40), fact = { pr: 77001, merged: true, landedHead: head, files: ['src/list.ts', 'src/list.test.ts'], securityFindings: [], binding: { declared: [asks, sibling, ROLES], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/77001-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 3, fail: 0 } } };
    const judged = (answered: boolean) => { const { verdicts } = planTick({ now: new Date(), version: V, cells: w.items.map(x => ({ id: x.id, status: x.id === why && answered ? 'done' : 'yellow', evidence: '#77001', source: x.source, body: x.body })), prFacts: new Map([[77001, fact]]), holds: [], blocks: [], hands: [] } as never, emptyState()); return [ROLES, asks, sibling].map(id => verdicts.get(id)?.kind); };
    assert.deepEqual([judged(false), judged(true)], [['missing', 'missing', 'sign'], ['missing', 'sign', 'sign']]);
  }),
];
