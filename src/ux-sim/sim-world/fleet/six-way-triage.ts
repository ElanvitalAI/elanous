// SIX-WAY-TRIAGE — a goal whose lines are not all met after its first implementation takes one of six ways. Real: the graph with its
// policy, the two nodes, the rules of the lines, and for the HQ side the conductor's own harvest, autopsy, read and write nodes, the
// checklist and the judge. Synthetic: the words of the brains, the folder and the servers.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { planTick } from '../../../judge-butler/body.js';
import { emptyState } from '../../../judge-butler/memory.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeRead, nodeRoute, notePiece, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pruneCheckpoints, resumeFor, type CheckpointState } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import type { EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import { runBodyWrap, type WrapRow } from '../../../worker/body-wrap.js';
import { createTriage, endWords, prerequisiteWords, restWords, WAYS, type Way } from '../../../worker/triage.js';
import { guarded, readConditions, type DoneLine } from '../../../worker/wrap-author.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const ID = 'LIST-COMMAND-SHOWS-ROWS', FIRST = 'LIST-FILE-FORMAT';
const LINES: readonly DoneLine[] = [{ id: 'W1', text: 'The command prints the three rows of a file with three rows' }, { id: 'W2', text: 'With an unreadable file the command says so and exits 1' }];
const HOLDS = "expect(rows).toEqual(['a', 'b', 'c'])", SAYS = "expect(code).toBe(1)", WEAK = 'expect(code).toBeDefined()';
interface Body { /** The assertion named for each line after so many repairs. */ proofs(repairs: number): Partial<Record<string, string>>; said?: string; work?: string | null; check?: string | null; changed?: boolean; keepsTests?: boolean; goal?: string; green?: boolean; passes?: boolean; landed?: boolean; answer?(prompt: string): string | null; lines?: readonly DoneLine[] }
/** One walk of the real graph over a synthetic body. */
async function walk(root: string, name: string, b: Body) {
  const dir = join(root, name), rows: WrapRow[] = [], asks: string[] = [], told: string[] = [], source = [HOLDS, SAYS, WEAK].join(';\n'); mkdirSync(dir, { recursive: true });
  let repairs = 0, lines = b.lines ?? LINES, delivered: string[] | null = null;
  const read = () => { const p = b.proofs(repairs); writeFileSync(join(dir, 'self-check.json'), JSON.stringify({ conditions: Object.fromEntries(Object.entries(p).map(([id, assert]) => [id, { file: 'src/list.test.ts', assert }])) })); return readConditions(dir, lines, () => source); };
  const six = createTriage({ id: ID, goal: b.goal ?? 'Make the list.', guarded: guarded(b.goal ?? 'Make the list.'), lines: () => lines, setLines: l => { lines = l; }, read, source: () => source, said: () => b.said ?? '', changed: () => b.changed !== false,
    keepsTests: () => b.keepsTests !== false, passes: async () => b.passes !== false && !b.check, green: async () => b.green === true, scenes: [], landed: () => b.landed ? 'abc1234' : null, missing: prerequisiteWords(), ask: async prompt => { asks.push(prompt); return b.answer?.(prompt) ?? null; } });
  const r = await runBodyWrap({ acts: ['continue', 'author'], record: x => rows.push(x), rejudge: six.rejudge, triage: six.triage, repair: async (_r, ask) => { repairs++; told.push(ask); return null; },
    step: async step => { if (step === 'work') return b.work ?? null; if (step === 'check') return read().no ?? b.check ?? null; if (step === 'pr') delivered = lines.map(l => l.id); return null; } });
  return { ok: r.ok, limit: r.limit, end: r.way, ways: rows.filter(x => x.step === 'triage').map(x => x.outcome as Way), path: r.run.path.map(String), asks, told, repairs, delivered: delivered as string[] | null, rest: six.rest.map(l => l.id), report: six.report() };
}
const states = (report: string): string[] => [...report.matchAll(/^- W\d (\w+):/gmu)].map(m => m[1]!);
const both = () => ({ W1: HOLDS, W2: SAYS });
const looks = (easier: (prompt: string) => boolean) => (prompt: string) => prompt.includes('Assertion in') ? JSON.stringify(LINES.filter(l => prompt.includes(`${l.id}: `)).map(l => ({ id: l.id, easier: l.id === 'W2' && easier(prompt), why: 'only that there is a code' }))) : null;

type Fleet = { dir: string; d(): ConductorDeps; ledger(): Ledger; board(): string[]; main: string[]; next(): Promise<string[]>; events(): Record<string, unknown>[] };
/** HQ with the real checklist: one goal placed on a server, which answers with `summary`. */
async function hq<T>(root: string, answer: { state: string; summary: string }, use: (f: Fleet) => Promise<T>, open = true): Promise<T> {
  const V = '9.9.21', prev = getElanousConfigDirOverride(), from = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  try {
    for (const [id, priority] of [[ID, 'P1'], [FIRST, 'P2'], ['OTHER-URGENT-CELL', 'P0']] as const) addItem(V, { id, title: id, priority, dispatchKind: 'code', doneCriterion: `${id} done`, contract: simCellContract(id) });
    const dir = join(root, 'loop-agents', 'fleet-conductor'), at = new Date(), main: string[] = [], policy = loadFleetConductorPolicy(); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { [ID]: { id: ID, version: V, kind: 'implement', world: 'fleet', priority: 'P1', title: ID, done: 'd', route: 'goal', why: '', status: 'placed', attempts: 0, at: at.toISOString(), triedHosts: [], goal: 'Make the list.', contract: simCellContract(ID), batch: 'b', host: 'far' } },
      batches: { b: { id: 'b', host: 'far', goals: [ID], at: at.toISOString(), state: 'placed', account: null, executionPath: 'subagent', hostClass: 'fixed' } } }));
    const ports = { boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardSet: () => true, boardList: () => listChecklist(V).items, mail: () => true, hosts: () => ['sim-host'], preemptible: () => true, brain: async () => null,
      cellAdd: (c: EdgeCell) => { throw new Error(`a cell of its own: ${c.id}`); }, pieceNote: (...asked: Parameters<typeof notePiece>) => open ? notePiece(...asked) : null, boardPredecessors: (cell: string, version: string, predecessors: readonly string[]) => { setItem(version, cell, { predecessors: [...predecessors] }, 'OP'); return true; },
      accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: ID, workerId: 'w', left: [], ...answer }] }), pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
      prView: () => null, prReady: () => false, crossStatus: () => crossVersionStatusMap(), mainSubjectsRead: () => main } as unknown as ConductorPorts;
    const d = (): ConductorDeps => ({ dir, now: at, policy, ports, runId: 'sim' });
    await runConductorNode('harvest', d());   // with its short second turn, as the graph does it
    return await use({ dir, d, main, ledger: () => readLedger({ dir }), board: () => listChecklist(V).items.map(x => x.id), events: () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>),
      next: async () => { for (const f of ['conductor.lock', 'candidates.json']) rmSync(join(dir, f), { force: true }); await nodeRead(d()); return (JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[] }).candidates.map(c => c.id); } });
  } finally { if (prev && from) setElanousConfigDir(prev, from); else resetElanousConfigDir(); }
}
const scene = (id: string, title: string, body: (root: string) => Promise<Record<string, unknown> | void>): SimWorldScenario => ({ id: `SIX-WAYS-${id}`, title, async run(ctx) {
  try { ctx.recorder.event('six-ways', (await body(ctx.universeRoot)) ?? {}); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the way differs', diff: String(error instanceof Error ? error.message : error).replace(/^Expected values.*\n/u, '').replace(/\s+/gu, ' ').slice(0, 2500) }; }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('AGAIN', 'A line without a proof goes back alone, and the walk ends with every line met', async root => {
    const r = await walk(root, 'again', { proofs: n => n ? both() : { W1: HOLDS }, answer: looks(() => false) });
    assert.deepEqual([r.ok, r.ways, r.repairs, r.delivered, r.rest], [true, ['again'], 1, ['W1', 'W2'], []], JSON.stringify(r));
    assert.ok(r.told[0]!.includes('- W2: ') && r.report.includes('W1 met') && r.report.includes(HOLDS), r.report);
    // Nothing is left to do: every line is met at once and no way is taken.
    const clean = await walk(root, 'clean', { proofs: both, answer: looks(() => false) });
    assert.deepEqual([clean.ok, clean.ways, clean.asks.length], [true, [], 1]);
  }),
  scene('PREREQUISITE', 'An earlier cell that is not on main: the goal waits for it, the cell goes first, and the goal goes on from its own files when it lands', async root => {
    const said = `CHILD_HARNESS_END blocked The prerequisite ${FIRST} is not on main yet.`, r = await walk(root, 'wait', { proofs: () => ({ W1: HOLDS }), work: 'gave up with work left: x', said }), there = await walk(root, 'there', { proofs: () => ({ W1: HOLDS }), work: 'gave up with work left: x', said, landed: true });
    assert.deepEqual([r.ok, r.end?.way, r.end?.on, r.repairs, r.path.at(-1)], [false, 'prerequisite', FIRST, 0, 'aside']);
    assert.ok(there.end === undefined && there.told[0]!.includes(`${FIRST} is on main already. Merge origin/main`), JSON.stringify(there.told));
    return hq(root, { state: 'failed', summary: `incomplete blocked · ${endWords(ID, r.end!)} · turns 2` }, async f => {
      assert.equal((nodeAutopsy(f.d()) as unknown as { decided: Record<string, string> }).decided[ID], 'child-needs-decompose→prerequisite');
      // HQ clears the saved work of goals that ended. This one says «failed», and is not over: its files stay while it waits, and after that.
      const kept = () => { const s = { goals: { [ID]: { goal: ID, host: 'far', head: 'a'.repeat(40), reason: `waits for ${FIRST}` }, OVER: { goal: 'OVER', host: 'far', head: 'a'.repeat(40), reason: 'every' } }, hosts: {} } as unknown as CheckpointState; pruneCheckpoints(s, f.ledger()); return Object.keys(s.goals); }, held = kept(), was = f.ledger().goals[ID]?.status;
      const waiting = await f.next(); f.main.push(`[OP] the format (${FIRST}) (#101)`); const after = await f.next();
      assert.deepEqual([waiting[0], waiting.includes(ID), after.includes(ID)], [FIRST, false, true], JSON.stringify({ waiting, after }));
      assert.deepEqual([was, held, f.ledger().goals[ID], kept()], ['failed', [ID], undefined, [ID]]);
      const saved = { goals: { [ID]: { goal: ID, host: 'far', head: 'a'.repeat(40), reason: `waits for ${FIRST}` } }, hosts: {} } as unknown as CheckpointState;
      assert.deepEqual([resumeFor(saved, { id: ID }, 'near')?.host, resumeFor({ ...saved, goals: { [ID]: { ...saved.goals[ID]!, reason: 'every' } } }, { id: ID }, 'near')], ['far', null]);
      return { waiting, after };
    });
  }),
  scene('SPLIT', 'A goal that is more than one body can do becomes one step per line in its own cell; the first step goes to a body, and the goal waits', async root => {
    const r = await walk(root, 'big', { proofs: () => ({}), said: 'This needs-decompose: two areas.' });
    assert.deepEqual([r.end?.way, r.end?.rest?.map(l => l.text), r.repairs, r.ways], ['split', LINES.map(l => l.text), 1, ['again', 'split']]);
    // One line, and no rule fits: a brain is asked once. An answer without pieces that can be checked is not taken.
    const one = { proofs: () => ({}), lines: LINES.slice(0, 1) }, asked = await walk(root, 'asked', { ...one, answer: () => JSON.stringify({ way: 'split', pieces: LINES.map(l => l.text), why: 'two results' }) }), vague = await walk(root, 'vague', { ...one, answer: () => '{"way":"split","pieces":["it works","tests pass"]}' });
    assert.deepEqual([asked.end?.rest?.length, asked.asks.length, vague.end, vague.limit, vague.asks.length], [2, 1, undefined, 'same', 1]);
    // A board that takes no piece: the owner of the cards has the pieces by mail, and the goal is judged like any other. It does not stand still.
    await hq(join(root, 'closed'), { state: 'failed', summary: `incomplete blocked · ${endWords(ID, r.end!)} · turns 2` }, async f => {
      assert.ok(f.events().some(e => e.kind === 'rest-registered' && e.mailed === true && !(e.steps as string[]).length)); const g = f.ledger().goals[ID]!; assert.deepEqual([g.status, !!g.rest, g.rest === g.restRegistered], ['autopsy', true, true]);
      assert.ok((nodeAutopsy(f.d()) as unknown as { decided: Record<string, string> }).decided[ID], 'the goal is judged');
    }, false);
    return hq(root, { state: 'failed', summary: `incomplete blocked · ${endWords(ID, r.end!)} · turns 2` }, async f => {
      const steps = [`${ID}-STEP-1`, `${ID}-STEP-2`], next = await f.next(), l = f.ledger();
      assert.deepEqual([f.board().length, next.includes(ID), l.goals[ID]!.steps?.map(s => s.id), steps.map(s => l.goals[s]?.status)], [3, false, steps, ['routed', undefined]], JSON.stringify(next));
      assert.ok(f.events().some(e => e.kind === 'six-ways' && e.way === 'split'));
      return { next };
    });
  }),
  scene('PARTIAL', 'The proven lines are delivered, the rest stands in the cell as rows, and a cell is not green while a piece of before 12-31 is open', async root => {
    const half = { proofs: () => ({ W1: HOLDS }) }, r = await walk(root, 'half', half), tests = await walk(root, 'tests', { ...half, keepsTests: false });
    assert.deepEqual([r.ok, r.ways, r.delivered, r.rest], [true, ['again', 'again', 'partial'], ['W1'], ['W2']], JSON.stringify(r.ways));
    assert.ok(r.report.startsWith(`Partly done: ${ID} stays open`) && r.report.includes('- W2 open'), r.report);
    // A change that had to alter what a test expects is not cut in half; a scene that is red proves no line.
    const red = await walk(root, 'red', { proofs: both, check: 'self-check: sim/PART is not green' });
    assert.deepEqual([tests.delivered, tests.ways.includes('partial'), red.delivered, red.ways.includes('partial')], [null, false, null, false]);
    // A proof that is only named is not a proof: when it does not pass by itself, nothing of the change is kept and both lines stay open.
    const claim = await walk(root, 'claim-half', { ...half, passes: false });
    assert.deepEqual([claim.ways.includes('partial'), claim.delivered, claim.end?.way, claim.end?.rest?.map(l => l.id)], [false, null, 'split', ['W1', 'W2']], JSON.stringify(claim.ways));
    return hq(root, { state: 'done', summary: `${restWords(LINES.slice(1))}\nCHILD_RESULT ${ID} pr=77001 head=${'b'.repeat(40)} way=partial` }, async f => {
      assert.deepEqual([f.board().length, listChecklist('9.9.21').items.find(x => x.id === ID)!.contract!.core.map(r => r.claim).includes(LINES[1]!.text)], [3, true], f.board().join());
      const head = 'c'.repeat(40), fact = { pr: 77001, merged: true, landedHead: head, files: ['src/list.ts', 'src/list.test.ts'], securityFindings: [], binding: { declared: [ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/77001-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 3, fail: 0 } } };
      const judged = (rest: string) => planTick({ now: new Date(), version: 'v', cells: [{ id: ID, status: 'yellow', evidence: '#77001' }, { id: `${ID}-REST-OPEN`, status: rest }], prFacts: new Map([[77001, fact]]), holds: [], blocks: [], hands: [] } as never, emptyState()).verdicts.get(ID);
      assert.deepEqual([judged('yellow')?.kind, judged('green')?.kind], ['missing', 'sign'], JSON.stringify([judged('yellow'), judged('green')]));
    });
  }),
  scene('CRITERIA', 'A line the code contradicts goes to the author once; a proof that shows less than its line is sent back, and after the second one the line stays open', async root => {
    let wrong = true; const r = await walk(root, 'wrong', { proofs: both, get check() { const w = wrong ? 'condition-wrong: W2 «x» · src/list.ts:4 makes the file' : null; wrong = false; return w; } });
    assert.deepEqual([r.ok, r.ways, r.path.filter(p => p === 'author').length], [true, ['criteria'], 2], JSON.stringify(r));
    const fixed = await walk(root, 'fixed', { proofs: n => n ? both() : { W1: HOLDS, W2: WEAK }, answer: looks(p => p.includes(`: ${WEAK}`)) });
    assert.deepEqual([fixed.ok, fixed.ways, fixed.asks.length, fixed.delivered], [true, ['again'], 2, ['W1', 'W2']], JSON.stringify(fixed));
    assert.ok(fixed.told[0]!.includes('1 of 2 proofs show less than their line') && fixed.told[0]!.includes('only that there is a code'), fixed.told[0]);
    const never = await walk(root, 'never', { proofs: n => ({ W1: HOLDS, W2: n ? SAYS : WEAK }), answer: looks(() => true) }), silent = await walk(root, 'silent', { proofs: both, answer: () => null });
    assert.deepEqual([never.delivered, never.rest, never.asks.length, silent.ok, silent.asks.length], [['W1'], ['W2'], 2, true, 1], JSON.stringify(never));
    // Silence is no yes: a line the other brain did not answer for, or answered without a yes or no, says that nobody looked.
    const part = await walk(root, 'part', { proofs: both, answer: () => '[{"id":"W1","easier":false,"why":""},{"id":"W2","why":"hm"}]' });
    assert.deepEqual([states(silent.report), states(part.report), states(fixed.report)], [['unseen', 'unseen'], ['met', 'unseen'], ['met', 'met']], part.report);
  }),
  scene('DONE', 'What is on main already is closed with a scene that is green without a change; the word alone is not enough', async root => {
    const said = 'already-on-main: fleet/LIST-ROWS', words = { proofs: () => ({}), changed: false, work: 'no new commit: nothing changed', said }, r = await walk(root, 'done', { ...words, green: true }), claim = await walk(root, 'claim', words);
    assert.deepEqual([r.end?.way, r.end?.on, r.repairs, claim.ways.includes('done'), claim.repairs], ['done', 'fleet/LIST-ROWS', 0, false, 2]);
    assert.match(endWords(ID, r.end!), new RegExp(`^CHILD_RESULT ${ID} pr=none already-on-main fleet/LIST-ROWS`, 'mu'));
  }),
  scene('NOT-MONEY-NOR-SECRETS', 'Goals about secrets, money, deletion or customers, and refused rights, take none of the six ways', async root => {
    const said = `The prerequisite ${FIRST} is not on main. needs-decompose.`;
    for (const goal of ['Change what a payment costs.', 'Delete the old rows.', 'Rotate the credentials.', 'Write to every customer.']) { const r = await walk(root, 'guarded', { goal, proofs: () => ({ W1: HOLDS }), said }); assert.deepEqual([r.ways, r.end, r.path.at(-1), r.delivered], [[], undefined, 'up', null], goal); }
    for (const work of ['blocked on access: $ x → permission denied', 'security-result-refused: src/secret/x.ts']) { const r = await walk(root, 'rights', { work, proofs: () => ({}), said }); assert.deepEqual([r.ways, r.repairs, r.path.at(-1)], [[], 0, 'up'], work); }
    assert.equal(WAYS.length, 6);
  }),
];
