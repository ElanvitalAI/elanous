// 12-29: the full type check of main found no error for two hours and 196 cells of recorded type errors stood open, because nobody read it back.
// Real: a git repository without a working folder, the board, the log of the check, the judge's round. Synthetic: the servers of the check, the reader.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { runTick } from './src/judge-butler/body.ts';
import { fileMemory } from './src/judge-butler/memory.ts';
import { gitSceneSourceAt, sceneModule } from './src/kit/requirement-judge/sim-evidence-scenes.ts';
import { addItem, judgeCellInput, listChecklist, setItem } from './src/release-loop/checklist.ts';
import { closeGoneTypes, TYPES_NOT_LOOKED_AT } from './src/release-loop/gone-types.ts';
const top = process.argv[1], SCENE = 'SETTLED-FORMULA-ONE', module = sceneModule('supervisors', SCENE), LAMP = 'src/kit/lamp.ts', V = '9.9.9';
const DONE = 'Main has none of these errors. Repair the cause where it is: no any, no @ts-ignore, no weaker product type. One pull request.';
const failures = [], want = (label, yes, seen) => { if (!yes) failures.push(label + ': ' + JSON.stringify(seen)?.slice(0, 600)); };
let n = 0;
const world = c => {
  const root = mkdtempSync(join(top, 'gone-types-')), work = join(root, 'work'), repo = join(root, 'repo.git'), id = c.id ?? 'MAIN-TYPES-0000AAAA000' + (n++ % 10);
  setElanousConfigDir(root); mkdirSync(work); mkdirSync(join(root, 'land-rail'));
  const g = (...a) => execFileSync('git', ['-C', work, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { encoding: 'utf8' }).trim();
  const put = (p, t) => { mkdirSync(dirname(join(work, p)), { recursive: true }); writeFileSync(join(work, p), t); }, commit = t => { g('add', '-A'); g('commit', '-qm', t); return g('rev-parse', 'HEAD'); };
  const file = c.file ?? LAMP;
  g('init', '-qb', 'main'); put('tsconfig.json', JSON.stringify({ include: ['src/**/*.ts'] })); put(file, 'export const lamp: number = "on";\n'); put(module, readFileSync(module, 'utf8')); const first = commit('base');
  put(file, c.repair ?? 'export const lamp: string = "on";\n'); const landing = commit('the lamp is a word (#301)');
  if (c.settings) put('tsconfig.json', JSON.stringify(c.settings)); put('notes.txt', 'a\n'); const later = commit('something else');
  execFileSync('git', ['clone', '-q', '--bare', work, repo]); execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', later]);
  const row = (head, host, more = {}) => ({ at: '2026-12-28T00:00:00Z', head, prev: null, sec: 9, verdict: 'same', errors: 0, host, by: 'tsgo', rc: 0, files: 900, ...more });
  const log = c.log ? c.log(row, { first, landing, later }) : [row(landing, 'server-a'), row(later, 'server-b')];
  writeFileSync(join(root, 'land-rail', 'main-types.jsonl'), log.map(r => JSON.stringify(r)).join('\n') + '\n');
  const proof = { kind: 'sim', ref: 'supervisors/' + SCENE, status: 'exists' };
  const contract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: DONE, security4: 'none', proof }], edges: [], fault_without_edge: 'one error, one repair',
    universe: [{ id: 'U1', universe: 'test', event: 'The shipped path meets the state that TRAIN-MANAGER saw at main-types:AAAA: Main has type errors in ' + file, proof }] };
  const body = 'Main has type errors in ' + file + '\nOriginal record: seen by TRAIN-MANAGER · head ' + (c.seenOn === 'later' ? 'f'.repeat(40) : first) + '\n' + (c.noError ? '' : file + ": error TS2322: Type 'string' is not assignable to type 'number'.");
  addItem(V, { id, title: c.title ?? 'Main has type errors in ' + file, body, doneCriterion: DONE, contract }); if (c.pr) setItem(V, id, { evidence: '#301\nE4 test 층 — runId ' + id + ' · 칸 ' + id + ' · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0' }, 'sim');
  return { root, repo, id, file, landing, later, cell: () => listChecklist(V).items.find(i => i.id === id) };
};
const close = c => { const w = world(c), said = closeGoneTypes(V, { repo: w.repo, stateRoot: w.root, now: () => new Date('2026-12-28T01:00:00Z'), dryRun: !!c.dry }); return { w, said, cell: w.cell() }; };

// 1. A cell without a landing.
const gone = close({});
want('the cell ends', gone.cell.status === 'done' && gone.said[0]?.closed, gone.said);
want('it says what was not looked at, and the servers, exits and counts', gone.cell.evidence.includes(TYPES_NOT_LOOKED_AT) && /server-b: exit 0 over 900 files/.test(gone.cell.evidence) && /server-a/.test(gone.cell.evidence) && gone.cell.evidence.includes('not a green cell'), gone.cell.evidence);
setItem(V, gone.w.id, { status: 'yellow', reason: 'the failure is there' }, 'OP'); want('it can be taken back', gone.w.cell().status === 'yellow', gone.w.cell());
const dry = close({ dry: true }); want('a look writes nothing', dry.cell.status === 'yellow' && dry.said[0].closed, dry);
const stays = (label, c, why) => { const got = close(c); want(label, got.cell.status === 'yellow' && !got.said.some(x => x.closed) && why.test(got.said.map(x => x.why).join()), got.said); };
stays('one server twice', { log: (row, h) => [row(h.landing, 'server-a'), row(h.later, 'server-a')] }, /two servers/);
stays('an error came back', { log: (row, h) => [row(h.landing, 'server-a'), row(h.landing, 'server-b'), row(h.later, 'server-a', { errors: 2, rc: 2 })] }, /counts 2 errors/);
stays('an error between the two', { log: (row, h) => [row(h.landing, 'server-b'), row(h.landing, 'server-c', { errors: 1, rc: 2 }), row(h.later, 'server-a')] }, /counts 1 errors/);
stays('the last check did not end', { log: (row, h) => [row(h.landing, 'server-a'), row(h.landing, 'server-b'), { at: '2026-12-28T00:30:00Z', head: h.later, verdict: 'unmeasured' }] }, /did not end by itself/);
stays('a checker that read no file', { log: (row, h) => [row(h.landing, 'server-a'), row(h.later, 'server-b', { files: 0 })] }, /no exit 0 over a counted list/);
stays('a line of the older check without a count', { log: (row, h) => [row(h.landing, 'server-a'), row(h.later, 'server-b', { files: undefined, rc: undefined })] }, /no exit 0 over a counted list/);
stays('a file that the check does not read', { file: 'apps/lamp.tsx' }, /does not read apps/);
stays('a file that was taken out of the list', { settings: { include: ['src/**/*.ts'], exclude: ['src/kit/**'] } }, /does not read src/);
stays('a check older than the record', { seenOn: 'later' }, /does not hold the main of the record/);
stays('a record without an error text', { noError: true }, /names no error/);
stays('a cell with a landing', { pr: true }, /the judge reads it/);
for (const word of ['payment', 'customer', 'deletion', 'billing']) stays(word, { title: 'Main has type errors in the ' + word + ' page' }, /a person reads it/);
stays('a guarded file', { file: 'src/billing/lamp.ts' }, /a person reads it/);

// 2. A cell with a landing: the judge's reader gets the check and the change, and the scene still has to pass.
const judge = async c => {
  const w = world({ pr: true, ...c }), head = w.landing, asked = [], signed = [];
  const facts = new Map([[301, { pr: 301, merged: true, landedHead: head, files: [w.file, module], securityFindings: [], binding: { declared: [w.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    reviewCoreClear: true, securityClear: true, receipt: { head, dir: w.root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [w.file], grade: 'L2' } }]]);
  const summaries = c.red ? [] : [1, 2, 3, 4, 5].map(seed => ({ runId: '301-' + head.slice(0, 12) + '-s' + seed + '-' + SCENE, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, verdict: 'pass', actual: 'pass' })) } }));
  const cell = judgeCellInput(w.cell());
  const r = await runTick({ now: new Date('2026-12-28T02:00:00Z'), version: V, main: w.later, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, { memory: fileMemory(join(w.root, 'state')), merged: new Set([301]), readCell: () => cell, freshFacts: () => facts,
    sign: (_c, text, _e, _b, write) => write(() => { signed.push(text); }), desk: { submit: (kind, p) => ({ key: kind + '-' + p.cell, reused: false, status: 'queued' }), collect: () => [] },
    expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null, cellReviewContext: { stateRoot: w.root, repo: w.repo, main: w.later, undoRoot: () => w.root }, simSourceAt: gitSceneSourceAt(w.repo), simSummaries: () => summaries,
    sceneWorlds: name => name === 'supervisors' ? new Set([SCENE]) : undefined, doorHoldMs: 0, decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => { if (input.sceneReview) asked.push(input); const ids = input.evidence.map(e => e.id), typed = ids.includes('TYPES');
      return { trusted: true, policyVersion: 'scene', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must', fulfilled: !input.sceneReview || (typed && !c.no), evidenceIds: !input.sceneReview ? [input.evidence[0].id] : typed ? c.cites ?? ['TYPES', 'CHANGE'] : [], reason: c.says ?? '+export const lamp: string = "on"; repairs it' })) }; } });
  return { signed: signed.length, asked, why: [...r.signRefused, ...r.notSigned].map(x => x.why).join(' | ') };
};
const yes = await judge({}), given = yes.asked[0]?.evidence ?? [], text = id => given.find(e => e.id === id)?.text ?? '';
want('the errors are gone and the change repairs them', yes.signed === 1, yes.why);
want('the reader gets the finished check and the whole change', /exit 0, 900 files, 0 errors/.test(text('TYPES')) && text('TYPES').includes('TS2322') && text('TYPES').includes(TYPES_NOT_LOOKED_AT) && text('CHANGE').includes('-export const lamp: number') && text('CHANGE').includes('+export const lamp: string'), given.map(e => [e.id, e.text.slice(0, 200)]));
const no = async (label, c, typed) => { const got = await judge(c); want(label + ' was signed', got.signed === 0, got.why); if (typed !== undefined) want(label + ': evidence given', got.asked.some(a => a.evidence.some(e => e.id === 'TYPES')) === typed, got.asked.map(a => a.evidence.map(e => e.id))); };
await no('the reader sees a hidden error', { no: true, repair: 'export const lamp: any = "on";\n', says: 'the any hides it' }, true);
await no('no changed line is quoted', { says: 'the check is clean' }, true);
await no('a line that is not in the change is quoted', { says: '+export const lamp: boolean = true;' }, true);
await no('only the check is cited', { cites: ['TYPES'] }, true);
await no('main has an error', { log: (row, h) => [row(h.landing, 'server-a'), row(h.later, 'server-b', { errors: 1, rc: 2 })] }, false);
await no('the checks are older than the landing', { log: (row, h) => [row(h.first, 'server-a'), row(h.first, 'server-b')] }, false);
await no('the scene has no green run', { red: true });
await no('a guarded word', { title: 'The password type of the lamp' }, false);
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GONE-TYPE-ERRORS-ARE-READ-FROM-THE-MAIN-CHECK',
  title: 'Recorded type errors that two full checks of main no longer find end their cell, and a landed repair is read by the judge',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 240_000 });
    ctx.recorder.event('gone-types', { seed: ctx.seed, status: r.status });
    return r.status === 0 ? { ok: true } : { ok: false, reason: 'a type check was read wrongly', diff: `${r.stdout.slice(-1500)}\n${r.stderr.slice(-3000)}` };
  },
}];
