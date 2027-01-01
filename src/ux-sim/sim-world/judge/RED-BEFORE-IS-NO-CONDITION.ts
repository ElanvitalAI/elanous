// The whole road of «it was red before the change»: a new feature without any earlier red goes from its contract to green without an undo run ·
// the one repair of a recorded red keeps its row and is asked for that run · a neighbour that names the same red has no such row · contracts
// that are on the board already lose exactly that sentence by one command, and one command puts it back.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const script = String.raw`
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { prepareChecklistAmend } from './src/cli/release-checklist-amend.ts';
import { runTick } from './src/judge-butler/body.ts';
import { fileMemory } from './src/judge-butler/memory.ts';
import { withPolicies } from './src/loop-agent/policy-context.ts';
import { repairCellContract } from './src/land-graph/repair-cell.ts';
import { elanGoalContract, NO_RED_NAMED } from './src/kit/fleet-conductor/external-goal.ts';
import { asksRedBefore, contractMark, NO_RED_REASON, withoutRedBefore } from './src/kit/goal-contract/red-before.ts';
import { addItem, addItems, checklistHistory, listChecklist, setItem, takeOutRedBefore } from './src/release-loop/checklist.ts';
const root = process.argv[1], V = '9.9.9', failures = [], notes = [];
setElanousConfigDir(root); console.error = line => notes.push(String(line));
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };
const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' }, at = id => listChecklist(V).items.find(i => i.id === id)?.contract;
// A row that three cells share is refused at the door, also when only the id differs: each cell gets words of its own.
const own = id => [...id.toLowerCase()].reverse().join('');
const contract = (id, more = {}) => ({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: own(id) + ' opens the page', security4: 'none', proof }], sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'The change is taken out again: ' + own(id) + ' opens the page', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: own(id) + ' is asked for', proof }], ...more });
const add = (id, more) => addItem(V, { id, title: id, doneCriterion: id + ' works', origin: { by: 'hand', via: 'sim' }, contract: contract(id, more) });

// 1. The board door: only the cell that names the recorded red keeps the row; nothing is refused.
add('NEW-FEATURE'); add('REPAIR', { repairs_red: 'eln fail show F-1' }); add('NEIGHBOUR', { repairs_red: 'eln fail show F-1' });
add('HALF', { core: [{ id: 'C1', claim: 'HALF shows two pages, and the scene is red when the change is taken out', security4: 'secret', proof }], edges: [{ id: 'E1', case: 'HALF meets an empty page', expect: 'pinned', proof }] });
add('ALIKE', { edges: [{ id: 'E1', case: 'A spot is taken out of the list while ALIKE runs', expect: 'pinned', proof }] });
want('a new feature is saved without the row and says why', at('NEW-FEATURE').edges.length === 0 && at('NEW-FEATURE').fault_without_edge === NO_RED_REASON && notes.some(n => n.includes('NEW-FEATURE') && n.includes('repairs_red')), [at('NEW-FEATURE'), notes]);
want('the repair of the recorded red keeps its row', at('REPAIR').edges[0]?.case === 'The change is taken out again: ' + own('REPAIR') + ' opens the page', at('REPAIR'));
want('a neighbour with the same red has no such row', at('NEIGHBOUR').edges.length === 0 && at('NEIGHBOUR').repairs_red === undefined, at('NEIGHBOUR'));
want('the promise beside the half sentence stays word for word', at('HALF').core[0].claim === 'HALF shows two pages' && at('HALF').core[0].security4 === 'secret' && at('HALF').edges[0].case === 'HALF meets an empty page', at('HALF'));
want('words that only look alike stay', at('ALIKE').edges.length === 1, at('ALIKE'));
want('a core row that says only this is never taken away', withoutRedBefore({ ...contract('X'), core: [{ id: 'C1', claim: 'The new scene is red on main', security4: 'none', proof }], edges: contract('X').edges }).contract.core.length === 1, 'core');
const file = join(root, 'contract.json'); writeFileSync(file, JSON.stringify({ ...at('NEW-FEATURE'), core: [{ ...at('NEW-FEATURE').core[0], claim: 'NEW-FEATURE opens the page, and the scene is red when the change is taken out' }] }));
want('a changed contract loses it too', prepareChecklistAmend(V, ['NEW-FEATURE'], { contract: file, reason: 'reworded' }).patch.contract.core[0].claim === 'NEW-FEATURE opens the page', notes);

// The two copied sentences of 12-29, 98 cells: only these words go, and words that only look alike stay.
const cut = event => withoutRedBefore({ ...contract('COPY'), edges: [], universe: [{ id: 'U1', universe: 'sim', event, proof }] }).contract.universe[0].event;
want('the copied event asks for the run on main only', cut('The scene desktop/A-ONE runs for seeds 1 to 3, once with the product change of A-ONE and once without it') === 'The scene desktop/A-ONE runs for seeds 1 to 3 on main', cut('The scene desktop/A-ONE runs for seeds 1 to 3, once with the product change of A-ONE and once without it'));
want('the install promise keeps every other branch', cut('장면 GREEN(서명 무효 · 잠긴 파일 · 키 없음 갈래 · 변이 RED) ⊕ 실기 설치·업데이트 1회') === '장면 GREEN(서명 무효 · 잠긴 파일 · 키 없음 갈래) ⊕ 실기 설치·업데이트 1회', cut('장면 GREEN(서명 무효 · 잠긴 파일 · 키 없음 갈래 · 변이 RED) ⊕ 실기 설치·업데이트 1회'));
for (const same of ['The page opens once with the key and once without it', 'The scene desktop/A runs for seeds 1 to 3, once with a network and once without it', '장면 GREEN(잠긴 파일 · 변이 RED)']) want('left as it stands: ' + same, cut(same) === same, cut(same));

// 2. The makers: a goal that ends no recorded red owes no such row.
const plain = elanGoalContract('ELAN-1', 'the page opens', { noEdge: NO_RED_NAMED, event: 'the page is asked for' });
want('a goal without a recorded red has none', plain.edges.length === 0 && plain.fault_without_edge === NO_RED_NAMED && !plain.repairs_red, plain);

// The repair of a pull request main has moved past (12-28 to 12-30, 114 cells): its edge is a case, not a run without the change. The sentence it used to write is known as such.
const landing = repairCellContract('LAND-REPAIR-7', 7, 'merge-conflict'), oldEdge = "The behaviour #7 repairs breaks on main's newer code, and the proof turns red";
want('a landing repair has an edge that asks for no red', landing.edges.length === 1 && !asksRedBefore(landing.edges[0].case) && landing.edges[0].case.includes('#7') && !/red|fails|taken out/.test(landing.edges[0].case), landing.edges);
for (const said of [oldEdge, 'Disabling the implementation makes this scene fail']) want('known as asking for a red: ' + said, asksRedBefore(said), said);
want('words beside it stay', !asksRedBefore("The behaviour #7 repairs breaks on main's newer code, and the person is told"), 'alike');

// The door for many cells at once (12-30: six cells of one file came in with the row): the same rule, also inside the file.
const many = addItems(V, [['FILE-ONE', {}], ['FILE-RED', { repairs_red: 'eln fail show F-2' }], ['FILE-SAME-RED', { repairs_red: 'eln fail show F-2' }]].map(([id, more]) => ({ id, title: id, doneCriterion: id + ' works', origin: { by: 'hand', via: 'sim' }, contract: contract(id, more) })));
want('a file of cells follows the same rule', many.errors.length === 0 && at('FILE-ONE')?.edges.length === 0 && at('FILE-ONE')?.fault_without_edge === NO_RED_REASON && at('FILE-RED')?.edges.length === 1 && at('FILE-SAME-RED')?.edges.length === 0, [many.errors, at('FILE-ONE'), at('FILE-RED'), at('FILE-SAME-RED')]);

// 3. Contracts that were on the board before: plan, dry run, write, undo.
const old = contract('OLD'), wide = contract('WIDE', { core: [{ id: 'C1', claim: 'The scene judge/A looks at every core row and the event of A: green on main, and red on the added checks when the product change of A is taken out', security4: 'none', proof }] });
for (const [id, was] of [['OLD', old], ['WIDE', wide], ['MOVED', contract('MOVED')]]) { add(id, { edges: [{ id: 'E1', case: own(id) + ' meets nothing', expect: 'pinned', proof }] }); setItem(V, id, { contract: was, reason: 'as it stood' }, 'OP'); }
const plan = ['OLD', 'WIDE', 'MOVED'].map(id => ({ cell: id, contract: contractMark(at(id)), rows: withoutRedBefore(at(id)).cuts }));
setItem(V, 'MOVED', { contract: { ...at('MOVED'), core: [{ ...at('MOVED').core[0], claim: 'MOVED promises something else' }] }, reason: 'reworded' }, 'OP');
const moved = JSON.stringify(at('MOVED')), dry = takeOutRedBefore(V, plan, 'OP', { reason: 'CEO', dryRun: true });
want('a dry run counts and writes nothing', dry.changed.join() === 'OLD,WIDE' && dry.rows === 3 && JSON.stringify(at('OLD')) === JSON.stringify(old), [dry, at('OLD')]);
const done = takeOutRedBefore(V, plan, 'OP', { reason: 'CEO 12-29 02:34' });
want('a contract that changed since it was read is left', done.skipped.length === 1 && done.skipped[0].cell === 'MOVED' && JSON.stringify(at('MOVED')) === moved, done);
want('exactly the sentence is gone', at('WIDE').core[0].claim === 'The scene judge/A looks at every core row and the event of A: green on main' && at('OLD').core[0].claim === old.core[0].claim && at('OLD').edges.length === 0 && at('OLD').universe[0].event === old.universe[0].event, [at('OLD'), at('WIDE')]);
want('no cell is signed by it', listChecklist(V).items.every(i => i.status === 'yellow'), listChecklist(V).items.map(i => i.status));
want('the history holds the old contract and who decided it', checklistHistory('OLD').some(h => h.field === 'contract' && JSON.stringify(h.from) === JSON.stringify(old) && h.reason.includes('CEO 12-29 02:34')), checklistHistory('OLD').slice(-3));
const forged = takeOutRedBefore(V, [{ cell: 'REPAIR', contract: contractMark(at('REPAIR')), rows: [{ row: 'C1', before: 'REPAIR opens the page', after: 'nothing' }] }], 'OP', { reason: 'x' });
want('the command takes out nothing else', forged.changed.length === 0 && at('REPAIR').edges.length === 1, forged);
takeOutRedBefore(V, plan, 'OP', { reason: '', undo: true });
want('one command puts all of it back', JSON.stringify([at('OLD'), at('WIDE')]) === JSON.stringify([old, wide]) && JSON.stringify(at('MOVED')) === moved, [at('OLD'), at('WIDE')]);

// 4. The judge: a refused row of a new feature asks for a check in its scene; only the repair is asked for a run without the change.
const head = 'a'.repeat(40), asked = [], PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts';
for (const id of ['NEW-FEATURE', 'REPAIR', 'NEIGHBOUR']) {
  const state = join(root, 'judge', id); mkdirSync(state, { recursive: true });
  const cell = { id, title: id, status: 'yellow', contract: at(id), evidence: '#101' };
  const facts = new Map([[101, { pr: 101, merged: true, landedHead: head, files: [PRODUCT], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
    receipt: { head, dir: state, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' } }]]);
  const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: '101-' + head.slice(0, 12) + '-s' + seed + '-SETTLED-FORMULA-ONE', summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: 'SETTLED-FORMULA-ONE', engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
  const goals = [];
  const ports = { memory: fileMemory(state), cellReviewContext: { stateRoot: state, repo: process.cwd(), main: head }, merged: new Set([101]), freshFacts: () => facts, readCell: which => which === id ? cell : null, sign: () => { throw Error('nothing is signed here'); },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, simSourceAt: (_h, path) => path.endsWith('.yaml') ? 'schema: 1\nworld: supervisors\nscenarios:\n  - id: SETTLED-FORMULA-ONE\n    module: src/ux-sim/sim-world/supervisors/settled-formula-one.ts\n' : 'import { contractEvidence } from "../../../kit/requirement-judge/contract-evidence.js";\nexport function check() { return contractEvidence; }\n', simSummaries: () => summaries, prSimSummaries: () => [], doorHoldMs: 0,
    undoMeasurementRefusal: input => { goals.push(input); return true; },
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(row => ({ id: row.id, classification: 'must', fulfilled: false, evidenceIds: [], reason: 'the scene does not look at it' })) }) };
  const seen = await withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ now: new Date('2026-12-29T03:00:00Z'), version: V, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports));
  asked.push({ id, goals, why: [...seen.signRefused, ...seen.notSigned].map(r => r.why).join(' ') });
}
const [feature, repair, neighbour] = asked;
want('a new feature is never asked for a run without its change', feature.goals.length === 0 && /the scene needs a check that measures C1/.test(feature.why), feature);
want('neither is the neighbour', neighbour.goals.length === 0 && /the scene needs a check that measures C1/.test(neighbour.why), neighbour);
want('the repair is asked for exactly its row', JSON.stringify(repair.goals) === JSON.stringify([{ cell: 'REPAIR', rows: ['E1'] }]), repair);
console.log(failures.join('\u2028'));
`;

const judged = withSceneProofs(async ({ green, rows }) => {
  const two = rows().filter(row => row.row !== 'E1');
  await green('new-feature-without-an-earlier-red', { instead: { fault_without_edge: 'The only edge asked for a red before the change' }, readers: [two, two] });
});

const run: SimWorldScenario['run'] = async ctx => {
  const door = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = door.status === 0 ? door.stdout.trim() : `the road stopped: ${door.stderr.slice(-1500)}`;
  if (said) return { ok: false, diff: said };
  return judged(ctx);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RED-BEFORE-IS-NO-CONDITION', title: 'Only the repair of a recorded red is asked for a run without its change; every other cell goes to green without one', run },
];
