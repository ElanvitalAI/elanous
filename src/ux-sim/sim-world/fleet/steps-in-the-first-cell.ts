// STEPS-IN-THE-FIRST-CELL — on 12-31, 870 of 9,400 open cells were pieces of another cell, and most were never signed. What a body leaves open and what a
// split cuts is now a row and a step of the first cell. Real: the harvest with its short turn, the read, route, write and verify nodes, the checklist and
// the judge. Synthetic: the last words of the bodies, the server, the letters, what landed on main and the judge's model.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, nodeVerify, nodeWrite, notePiece, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { CarriedCell } from '../../../kit/fleet-conductor/split-harvest.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { addItem, judgeCellInput, listChecklist, setItem, type ChecklistItem } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap, moveMany } from '../../../release-loop/feature-store.js';
import { endWords } from '../../../worker/triage.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const V = '9.9.24', X = 'STEPS-IN-THE-FIRST-CELL', HEAD = 'b'.repeat(40);
type Rows = readonly (readonly [claim: string, security4: GoalContract['core'][number]['security4']])[];
const contractOf = (id: string, rows: Rows): GoalContract => { const c = simCellContract(id); return { ...c, core: rows.map(([claim, security4], i) => ({ ...c.core[0]!, id: `C${i + 1}`, claim, security4 })) }; };
const delivered = (id: string, pr: number, ...said: string[]): string => `${said.map((s, i) => `DONE_CONDITION C${i + 1} ${s}\n`).join('')}CHILD_RESULT ${id} pr=${pr} head=${HEAD} expect=green`;

interface World { cells(): ChecklistItem[]; first(): ChecklistItem; goal(id: string): GoalRow | undefined; /** a body worked on this goal and ended so */ ends(id: string, state: string, summary: string, split?: readonly CarriedCell[]): Promise<void>; lands(pr: number): void; /** harvest rounds, so many minutes later */ later(min: number): Promise<void>; /** the read, route, write and verify nodes: every goal that a server may take now */ next(): Promise<GoalRow[]>; letters: string[]; clash: { n: number }; lost: { n: number }; /** the cell that the judge looks at when HQ is closed */ keep(item: ChecklistItem): void }
/** HQ with one cell on its board. */
async function hq(root: string, rows: Rows, use: (w: World) => Promise<void>): Promise<ChecklistItem | undefined> {
  const prev = getElanousConfigDirOverride(), from = getElanousConfigDirOverrideSource(); setElanousConfigDir(root);
  try {
    addItem(V, { id: X, title: 'the list', priority: 'P1', dispatchKind: 'code', doneCriterion: `${X} done`, contract: contractOf(X, rows) });
    const dir = join(root, 'loop-agents', 'fleet-conductor'), policy = loadFleetConductorPolicy(), merged = new Set<number>(), answers: Record<string, unknown> = {}, letters: string[] = [], clash = { n: 0 }, lost = { n: 0 }; let now = new Date();
    mkdirSync(dir, { recursive: true });
    const ports = { boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardSet: () => true, boardList: () => listChecklist(V).items, hosts: () => ['sim-host'], preemptible: () => true, brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }),
      mail: (_k: string, _f: string, _t: string, text: string) => { if (lost.n-- > 0) return false; letters.push(text); return true; }, launch: () => ({ ok: true, detail: 'ok' }), pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false,
      cellAdd: (c: EdgeCell) => { if (crossVersionStatusMap().has(c.id)) return 'exists'; addItem(V, { id: c.id, title: c.title, priority: c.priority as 'P1', doneCriterion: c.done, dispatchKind: c.kind ?? 'code', source: c.source, ...(c.kind ? {} : { contract: c.contract }), ...(c.body ? { body: c.body } : {}) }); return 'added'; },
      pieceNote: (...asked: Parameters<typeof notePiece>) => { if (clash.n-- > 0) throw new Error('the cell changed'); return notePiece(...asked); }, boardPredecessors: () => true, readBatch: (_h: string, b: string) => answers[b] ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [answers[b]] }) : null,
      crossStatus: () => crossVersionStatusMap(), mergedPrs: () => merged, mainSubjectsRead: () => [], mainScenes: () => new Map(), shipToHq: () => ({ ok: false, detail: 'sim' }) } as unknown as ConductorPorts;
    const d = (): ConductorDeps => ({ dir, now, policy, ports, runId: 'sim' }), ledger = (): { goals: Record<string, GoalRow>; batches: Record<string, unknown>; pregates: object } => { try { return JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')); } catch { return { goals: {}, batches: {}, pregates: {} }; } };
    let kept: ChecklistItem | undefined;
    await use({ letters, keep: item => { kept = item; }, clash, lost, cells: () => listChecklist(V).items, first: () => listChecklist(V).items.find(x => x.id === X)!, goal: id => readLedger({ dir }).goals[id], lands: pr => { merged.add(pr); }, later: async min => { now = new Date(+now + min * 60_000); for (let round = 0; round < 3; round++) await runConductorNode('harvest', d()); },
      ends: async (id, state, summary, split) => {
        const l = ledger(), b = `b${Object.keys(l.batches).length}`, at = now.toISOString();
        l.goals[id] = { ...(l.goals[id] ?? { id, version: V, kind: 'implement', world: 'fleet', priority: 'P1', title: id, done: 'd', route: 'goal', why: '', attempts: 0, at, triedHosts: [], goal: 'Do it.', contract: contractOf(X, rows) }), status: 'placed', batch: b, host: 'far' } as GoalRow;
        l.batches[b] = { id: b, host: 'far', goals: [id], at, state: 'placed', account: null, executionPath: 'subagent', hostClass: 'fixed' };
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); answers[b] = { id, workerId: 'w', left: [], state, summary, ...(split ? { split } : {}) };
        for (let round = 0; round < 3; round++) await runConductorNode('harvest', d());   // the later rounds must not write or ask again
      },
      next: async () => {
        now = new Date(+now + 60_000); for (const f of ['conductor.lock', 'candidates.json']) rmSync(join(dir, f), { force: true });
        await nodeRead(d()); nodeRoute(d()); await nodeWrite(d()); nodeVerify(d());
        return Object.values(readLedger({ dir }).goals).filter(g => ['routed', 'written', 'verified'].includes(g.status));
      } });
    return kept;
  } finally { if (prev && from) setElanousConfigDir(prev, from); else resetElanousConfigDir(); }
}

/** The judge over the first cell as the board has it now, when these scenes are green. */
async function signed(root: string, item: ChecklistItem, green: readonly string[]): Promise<boolean> {
  const pr = 77002, head = 'c'.repeat(40), file = 'src/kit/fleet-conductor/graph-nodes.ts', source = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
  let cell: CellIn = { ...judgeCellInput({ ...item, evidence: `#${pr} merged` }) };
  const facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [], binding: { declared: [X], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true, receipt: { head, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } }]]);
  const summaries = green.flatMap(s => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${s}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'fleet', scenario: s, engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));
  const ports: ButlerPorts = { memory: fileMemory(root), merged: new Set([pr]), freshFacts: () => facts, readCell: () => cell, sign: (_id, evidence, _expected, by, commit) => commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: by.decidedBy }; }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSummaries: () => summaries, simSourceAt: (_head, path) => source(path), doorHoldMs: 0,
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: [{ id: input.requirements[0]!.id, classification: 'must', fulfilled: true, evidenceIds: ['SCENE'], reason: [...sceneCheckLines(input.evidence[0]!.text, sceneModule('fleet', X)!, head, pr, (_h, path) => source(path))][0] ?? '' }] }) };
  await runTick({ now: new Date(), version: V, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
  return cell.status === 'green';
}

const scene = (id: string, title: string, body: (root: string) => Promise<void>): SimWorldScenario => ({ id: `${X}${id}`, title, async run(ctx) {
  try { await body(ctx.universeRoot); ctx.recorder.event('steps', { ok: true }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the steps are not in the first cell', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 2200) }; }
} });
const OPENS = 'the list opens', ROWS = 'the list shows each row once', EMPTY = 'an empty list says so', PAID = 'a payment is shown once';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('', 'Two pieces that a body leaves open are rows of its own cell, one next body gets them, and the cell is not signed before both are proven', async root => {
    const cell = await hq(join(root, 'hq'), [[OPENS, 'none'], [ROWS, 'none'], [EMPTY, 'none']], async w => {
    await w.ends(X, 'done', delivered(X, 701, 'proven a test', 'not-done no time', 'not-measured nobody looked'));
    assert.deepEqual(w.cells().map(x => x.id), [X], 'a piece became a cell');
    assert.deepEqual(w.first().contract!.core.map(r => [r.claim, r.proof.ref]), [[OPENS, `fleet/${X}`], [ROWS, `fleet/${X}-C2`], [EMPTY, `fleet/${X}-C3`]]);
    assert.ok(w.first().body!.includes(`Open after ${X}`) && w.first().body!.includes('no time'), w.first().body);
    // Its own pull request is on its way: nobody works beside it. When it is on main, one body goes on.
    assert.deepEqual((await w.next()).map(g => g.id), [], 'a second body beside the open pull request');
    w.lands(701);
    const goals = await w.next(), text = goals[0]?.goal ?? '';
    assert.deepEqual(goals.map(g => [g.status, g.kind, g.contract?.core.map(r => r.claim)]), [['verified', 'implement', [ROWS, EMPTY]]], JSON.stringify(goals));
    for (const part of [`${X} is one cell that is done in steps`, ROWS, EMPTY, 'no time', '#701', 'stays as it is', `칸: ${X}`, `fleet/${X}-C2`, `fleet/${X}-C3`]) assert.ok(text.includes(part), `the goal does not say «${part}»: ${text}`);
    assert.deepEqual((await w.next()).map(g => g.id), goals.map(g => g.id), 'two goals at once');
    w.keep(w.first());
    // The step proves both: nothing is left, no question goes out, and nobody is sent again.
    await w.ends(goals[0]!.id, 'done', `DONE_CONDITION C2 proven a test\nDONE_CONDITION C3 proven a test\nCHILD_RESULT ${goals[0]!.id} pr=702 head=${HEAD} expect=green`); w.lands(702);
    assert.deepEqual([(await w.next()).map(g => g.id), w.letters, w.cells().length], [[], [], 1]);
    });
    assert.deepEqual([await signed(join(root, 'j1'), cell!, [X]), await signed(join(root, 'j2'), cell!, [X, `${X}-C2`]), await signed(join(root, 'j3'), cell!, [X, `${X}-C2`, `${X}-C3`])], [false, false, true], 'signed before every row was proven');
  }),
  scene('-C2', 'A split of three steps makes no cell: the bodies get step 1, 2 and 3 in this order, each when the one before is on main', async root => {
    const cell = await hq(join(root, 'hq'), [['the whole list works', 'none']], async w => {
    const steps = [OPENS, ROWS, EMPTY], split = endWords(X, { way: 'split', why: 'three results', rest: steps.map((text, i) => ({ id: `W${i + 1}`, text })) });
    w.clash.n = 1;   // the board changes under the first try
    await w.ends(X, 'failed', `incomplete blocked · ${split} · turns 2`);
    assert.deepEqual(w.cells().map(x => x.id), [X], 'a step became a cell');
    assert.deepEqual(w.first().contract!.core.map(r => r.claim), ['the whole list works', ...steps]);
    assert.ok(steps.every((s, i) => w.first().body!.split('\n').includes(`${i + 1}. ${s}`)), w.first().body);
    for (const [i, claim] of steps.entries()) {
      const goals = await w.next(), g = goals[0]!;
      assert.equal(goals.length, 1, `step ${i + 1}: ${goals.map(x => x.id).join()}`);
      assert.ok(g.status === 'verified' && g.goal!.includes(`This goal is step ${i + 1} of 3: do this step only.`) && g.goal!.includes(`${i + 1}. ${claim} — NOW`) && steps.every(s => g.goal!.includes(s)), g.goal);
      // The last step also has what no piece names, so the whole is proven.
      assert.deepEqual(g.contract!.core.map(r => r.claim), i < 2 ? [claim] : ['the whole list works', claim]);
      await w.ends(g.id, 'done', `${g.contract!.core.map(r => `DONE_CONDITION ${r.id} proven a test`).join('\n')}\nCHILD_RESULT ${g.id} pr=${711 + i} head=${HEAD} expect=green`);
      assert.deepEqual((await w.next()).map(x => x.id), [], 'the next step before this one is on main');
      w.lands(711 + i);
    }
    assert.deepEqual([(await w.next()).map(g => g.id), w.goal(X)?.status, w.goal(X)?.pr, w.letters, w.cells().length], [[], 'done', 713, [], 1]);
    w.keep(w.first());
    });
    assert.deepEqual([await signed(join(root, 'j1'), cell!, [X]), await signed(join(root, 'j2'), cell!, [X, `${X}-C2`, `${X}-C3`])], [false, false], 'signed before the last step was proven');
  }),
  scene('-C3', 'What stays open a second time is one question and no body; a piece about money keeps its strictness; a closed cell loses nothing', async root => {
    const cell = await hq(join(root, 'again'), [[OPENS, 'none'], [PAID, 'data-loss']], async w => {
      await w.ends(X, 'done', delivered(X, 721, 'proven a test', 'not-done half of it')); w.lands(721);
      const [g] = await w.next();
      assert.deepEqual([g?.contract?.core.map(r => [r.claim, r.security4]), w.first().contract!.core[1]!.security4], [[[PAID, 'data-loss']], 'data-loss']);
      w.lost.n = 1;   // the letter is lost once
      await w.ends(g!.id, 'done', `DONE_CONDITION C2 not-done the other half\nCHILD_RESULT ${g!.id} pr=722 head=${HEAD} expect=green`); w.lands(722);
      assert.deepEqual([(await w.next()).map(x => x.id), w.cells().map(x => x.id), w.letters.length], [[], [X], 1], JSON.stringify(w.letters));
      assert.ok(w.letters[0]!.includes(PAID) && w.first().body!.includes(`Question after ${g!.id}`), w.first().body);
      w.keep(w.first());
      // A person takes the line out: one more body goes on with the same rows.
      setItem(V, X, { body: w.first().body!.split('\n').filter(line => !line.startsWith('Question after ')).join('\n') }, 'OP');
      assert.deepEqual((await w.next()).map(x => x.contract?.core.map(r => [r.claim, r.security4])), [[[PAID, 'data-loss']]]);
    });
    assert.equal(await signed(join(root, 'judge'), cell!, [X, `${X}-C2`]), false, 'signed on a scene that did not hold');
    // The cell left the boards that are worked on before the harvest: the owner of the cards has the words, and a lost letter goes out in the next round.
    await hq(join(root, 'closed'), [[OPENS, 'none'], [PAID, 'data-loss']], async w => {
      moveMany([X], V, 'archive-steps', 'OP', undefined, undefined, 'sim'); w.lost.n = 1;
      await w.ends(X, 'done', delivered(X, 731, 'proven a test', 'not-done half of it'));
      assert.deepEqual([w.cells().map(x => x.id), w.letters.length, w.letters[0]?.includes(PAID)], [[], 1, true], JSON.stringify(w.letters));
    });
    // The board refuses the grown contract for good. That is asked again for a while, and then the owner of the cards has the words, once.
    await hq(join(root, 'refused'), [[OPENS, 'none'], [PAID, 'data-loss']], async w => {
      w.clash.n = Infinity;
      await w.ends(X, 'done', delivered(X, 741, 'proven a test', 'not-done half of it')); await w.later(60);
      assert.equal(w.letters.length, 0, 'a letter while the board may still take it');
      await w.later(200); await w.later(200);
      assert.deepEqual([w.letters.length, w.letters[0]?.includes(PAID), w.goal(X)?.steps], [1, true, undefined], JSON.stringify(w.letters));
    });
  }),
  scene('-C4', 'The edges and events that each piece of a split names reach its body and the last judgement, and so does a condition whose row was changed', async root => {
    type Bound = readonly [edge: string, expect: 'fixed' | 'pinned', event: string];
    const child = (n: number, rows: Rows, [edge, expect, event]: Bound): CarriedCell => { const id = `${X}-W${n}`, c = contractOf(id, rows);
      return { id, title: id, done: 'd', source: `parent:${X} (FLEET-GOAL-AUTO-DECOMPOSE)`, body: `Split files: ["src/list${n}.ts"]\nDo piece ${n}. End with «CHILD_RESULT ${id} pr=». Commits carry «Co-authored-by: fleet-batch».`, predecessors: n > 1 ? [`${X}-W${n - 1}`] : [],
        contract: { ...c, edges: [{ ...c.edges[0]!, case: edge, expect }], universe: [{ ...c.universe![0]!, event }] } }; };
    const first: Bound = ['two rows with one name stay two', 'fixed', 'a list of a thousand rows is opened'], second: Bound = ['a list that is still loading is not empty', 'pinned', 'the last row is taken away while the list is open'];
    const bounds = (c: GoalContract | null | undefined) => ({ edges: (c?.edges ?? []).map(e => [e.case, e.expect, 'ref' in e.proof ? e.proof.ref : '']), events: (c?.universe ?? []).map(u => [u.event, 'ref' in u.proof ? u.proof.ref : '']) });
    const cell = await hq(join(root, 'hq'), [['the whole list works', 'none']], async w => {
      await w.ends(X, 'failed', 'incomplete blocked · split at HQ · turns 2', [child(1, [[OPENS, 'none'], [ROWS, 'none']], first), child(2, [[EMPTY, 'none']], second)]);
      assert.deepEqual([w.cells().map(x => x.id), w.first().contract!.core.map(r => r.claim)], [[X], ['the whole list works', OPENS, ROWS, EMPTY]]);
      const board = bounds(w.first().contract), had = [[first[0], first[1], `fleet/${X}-C2`], [second[0], second[1], `fleet/${X}-C4`]];
      assert.deepEqual([board.edges.slice(1), board.events.slice(1)], [had, [[first[2], `fleet/${X}-C2`], [second[2], `fleet/${X}-C4`]]], `the cell: ${JSON.stringify(board)}`);
      // Somebody writes one row of the cell in other words. The body of the step still gets the condition of its piece.
      const kept = w.first(); setItem(V, X, { contract: { ...kept.contract!, core: kept.contract!.core.map(r => r.claim === ROWS ? { ...r, claim: 'rows are shown' } : r) } }, 'OP');
      const [one] = await w.next(), a = bounds(one?.contract);
      assert.deepEqual(one?.contract?.core.map(r => r.claim), [OPENS, ROWS], 'a condition of the piece is gone');
      assert.ok(a.edges.some(e => e[0] === first[0] && e[1] === 'fixed') && a.events.some(e => e[0] === first[2]) && !JSON.stringify(a).includes(second[0]), `step 1: ${JSON.stringify(a)}`);
      for (const part of [ROWS, first[0], first[2]]) assert.ok(one!.goal!.includes(part), `the goal of step 1 does not say «${part}»: ${one!.goal}`);
      assert.equal(new Set(one!.contract!.edges.map(e => e.id)).size, one!.contract!.edges.length, 'two edges share a number');
      await w.ends(one!.id, 'done', `CHILD_RESULT ${one!.id} pr=751 head=${HEAD} expect=green`); w.lands(751);
      const [two] = await w.next(), b = bounds(two?.contract);
      assert.ok(two!.contract!.core.some(r => r.claim === EMPTY) && b.edges.some(e => e[0] === second[0] && e[1] === 'pinned') && b.events.some(e => e[0] === second[2]) && two!.goal!.includes(second[0]) && two!.goal!.includes(second[2]), `step 2: ${JSON.stringify(b)}`);
      setItem(V, X, { contract: kept.contract! }, 'OP'); w.keep(w.first());
    });
    const all = [X, `${X}-C2`, `${X}-C3`, `${X}-C4`], bare = { ...cell!, contract: { ...cell!.contract!, core: cell!.contract!.core.filter(r => r.claim !== OPENS) } };
    assert.deepEqual([await signed(join(root, 'j1'), cell!, all), await signed(join(root, 'j2'), bare, all.filter(s => s !== `${X}-C2`))], [true, false], 'the judge does not ask for the edge of a piece');
  }),
];
