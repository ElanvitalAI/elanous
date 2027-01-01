// 12-29: the reader refused cells whose one promise is that a red test passes again: no line of a scene measures that, the test itself does.
// Real: a git repository without a working folder, the board, the desk's round, the sealed record, the judge's round. Synthetic: the servers, the pull requests, the reader.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { runTick } from './src/judge-butler/body.ts';
import { fileMemory } from './src/judge-butler/memory.ts';
import { fileDeskStore } from './src/kit/gate-desk/index.ts';
import { loadJobKinds, offloadOutPaths } from './src/kit/gate-desk/live.ts';
import { gitSceneSourceAt, sceneModule } from './src/kit/requirement-judge/sim-evidence-scenes.ts';
import { addItem, judgeCellInput, listChecklist, setItem } from './src/release-loop/checklist.ts';
import { tickGoneDesk } from './src/release-loop/gone-fault-desk.ts';
const top = process.argv[1], SCENE = 'SETTLED-FORMULA-ONE', module = sceneModule('supervisors', SCENE), LAMP = 'src/kit/lamp.ts', TEST = 'src/kit/lamp.test.ts', NAME = TEST + ' > the lamp is on';
const REPRODUCE = 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.';
const failures = [], want = (label, yes, seen) => { if (!yes) failures.push(label + ': ' + String(seen).slice(0, 500)); };
let n = 0;
// One world a case: what the landing did to the test, how the two servers ended, what came to main afterwards.
const play = async c => {
  const root = mkdtempSync(join(top, 'gone-run-')), work = join(root, 'work'), repo = join(root, 'repo.git'), version = '9.9.9', id = 'FU-MAIN-0000AAA' + (n++);
  setElanousConfigDir(root); mkdirSync(work);
  const g = (...a) => execFileSync('git', ['-C', work, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { encoding: 'utf8' }).trim();
  const put = (p, t) => { mkdirSync(dirname(join(work, p)), { recursive: true }); writeFileSync(join(work, p), t); }, commit = t => { g('add', '-A'); g('commit', '-qm', t); return g('rev-parse', 'HEAD'); };
  const good = "test('the lamp is on', () => { expect(lamp()).toBe('on'); expect(lamp().length).toBe(2); });\n";
  g('init', '-qb', 'main'); put(LAMP, "export const lamp = () => 'off';\n"); put(TEST, good); put(module, readFileSync(module, 'utf8')); const before = commit('base');
  g('checkout', '-qb', 'repair'); put(LAMP, "export const lamp = () => 'on';\n"); if (c.test) put(TEST, c.test); const head = commit('repair');
  g('checkout', '-q', 'main'); g('merge', '-q', '--no-ff', '-m', 'the lamp is on again (#301)', 'repair'); const landing = g('rev-parse', 'HEAD');
  put('notes.txt', 'a\n'); const measured = c.early ? before : commit('something else');
  const publish = () => { execFileSync('git', ['clone', '-q', '--bare', work, repo]); };
  publish(); const at = sha => execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', sha]);
  at(g('rev-parse', 'HEAD'));
  const proof = { kind: 'sim', ref: 'supervisors/' + SCENE, status: 'exists' }, claim = c.claim ?? 'This recorded failure does not come back: ' + NAME;
  const contract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'Another lamp stays off', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'The check that failed runs on main after the repair: ' + NAME, proof }] };
  addItem(version, { id, title: c.title ?? 'RECOVERY test failure', body: NAME + '\nmore', doneCriterion: 'it passes', contract });
  setItem(version, id, { evidence: '#301\nE4 test 층 — runId ' + id + ' · 칸 ' + id + ' · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0' }, 'sim');
  const store = fileDeskStore(join(root, 'gate-desk')), start = Date.parse('2026-12-28T00:00:00Z');
  const desk = () => tickGoneDesk({ version, repo, main: measured, now: new Date(start), policy: { filesPerRound: 3, retryHours: 24, runsPerDay: 9, writeSeconds: 200 }, stateRoot: root, store, kinds: loadJobKinds(),
    readPr: () => ({ state: 'MERGED', mergeCommit: landing, files: [LAMP] }) });
  if (!c.silent) for (const [host, end] of c.runs ?? [['server-a', 'pass'], ['server-b', 'pass']]) {
    desk();
    for (const j of store.open().filter(j => j.by === 'gone-faults')) {
      const path = offloadOutPaths(root, j.key).stdout; mkdirSync(dirname(path), { recursive: true });
      const one = '<testcase name="' + (end === 'renamed' ? 'the lamp shines' : 'the lamp is on') + '" file="' + TEST + '">' + (end === 'fail' ? '<failure message="failed"/>' : end === 'skip' ? '<skipped/>' : '') + '</testcase>';
      if (end !== 'cut') writeFileSync(path, '<testsuites tests="1"><testsuite name="' + TEST + '" file="' + TEST + '" tests="1">' + (end === 'empty' ? '' : one) + '</testsuite></testsuites>');
      store.write({ ...j, status: 'done', host, endedAt: new Date(start + 60_000).toISOString(), result: { rc: end === 'fail' || end === 'cut' ? 1 : 0 } });
    }
  }
  if (!c.silent) desk();
  const kept = join(root, 'undo-records', 'main-runs.jsonl'); let record = ''; try { record = readFileSync(kept, 'utf8'); } catch {}
  if (c.forge) { mkdirSync(dirname(kept), { recursive: true }); appendFileSync(kept, JSON.stringify({ ...JSON.parse(c.forge), cell: id, main: measured, landings: [{ pr: 301, commit: landing }] }) + '\n'); }
  let main = g('rev-parse', 'HEAD');
  if (c.after) { put(...c.after); main = commit('later'); execFileSync('git', ['-C', repo, 'fetch', '-q', work, 'main']); }
  at(main);
  const row = () => listChecklist(version).items.find(i => i.id === id), signed = [], landedFiles = c.files ?? [LAMP, TEST, module];
  const facts = new Map([[301, { pr: 301, merged: true, landedHead: head, files: landedFiles, securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    reviewCoreClear: true, securityClear: true, receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [LAMP], grade: 'L2' } }]]);
  const summaries = c.red ? [] : [1, 2, 3, 4, 5].map(seed => ({ runId: '301-' + head.slice(0, 12) + '-s' + seed + '-' + SCENE, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, verdict: 'pass', actual: 'pass' })) } }));
  const cell = judgeCellInput(row());
  const r = await runTick({ now: new Date(start + 3_600_000), version, main, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, { memory: fileMemory(join(root, 'state')), merged: new Set([301]), readCell: () => cell, freshFacts: () => facts,
    sign: (cellId, text, _e, _b, write) => write(() => { signed.push(text); }), desk: { submit: (kind, p) => ({ key: kind + '-' + p.cell, reused: false, status: 'queued' }), collect: () => [] },
    expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null, cellReviewContext: { stateRoot: root, repo, main, undoRoot: () => root }, simSourceAt: gitSceneSourceAt(repo), simSummaries: () => summaries, sceneWorlds: world => world === 'supervisors' ? new Set([SCENE]) : undefined, doorHoldMs: 0,
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'scene', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must', fulfilled: !input.sceneReview, evidenceIds: input.sceneReview ? [] : [input.evidence[0].id], reason: 'the scene does not run the test' })) }) });
  return { signed: signed.length, why: [...r.signRefused, ...r.notSigned].map(x => x.why).join(' | '), record, evidence: row().evidence, status: row().status };
};
const refused = async (label, c, kept) => { const got = await play(c); want(label + ' signed', got.signed === 0, got.why); if (kept !== undefined) want(label + ' record', !!got.record === kept, got.evidence); return got; };

const yes = await play({});
want('the run of the test on two servers signs', yes.signed === 1, yes.why + ' ' + yes.evidence);
want('the desk ends the cell itself', yes.status === 'yellow', yes.status);
const line = JSON.parse(yes.record.trim() || '{}');
want('the record holds commit, command, end and time of both runs', /^[0-9a-f]{40}$/.test(line.main) && line.test === NAME && line.runs.length === 2 && line.runs.every(r => r.command.includes(TEST) && r.rc === 0 && r.endedAt) && !!line.at, yes.record);
want('the older sentence of these cells', (await play({ claim: REPRODUCE })).signed === 1, 'not signed');
await refused('no run', { silent: true }, false);
await refused('red on one server', { runs: [['server-a', 'pass'], ['server-b', 'fail']] }, false);
await refused('skipped', { runs: [['server-a', 'pass'], ['server-b', 'skip']] }, false);
await refused('cut short', { runs: [['server-a', 'pass'], ['server-b', 'cut']] }, false);
await refused('an empty list', { runs: [['server-a', 'pass'], ['server-b', 'empty']] }, false);
await refused('a renamed test', { runs: [['server-a', 'renamed'], ['server-b', 'renamed']] }, false);
await refused('one server twice', { runs: [['server-a', 'pass'], ['server-a', 'pass']] }, false);
await refused('the repair took a check away', { test: "test('the lamp is on', () => { expect(lamp()).toBe('on'); });\n" }, false);
await refused('the repair changed the expected value', { test: "test('the lamp is on', () => { expect(lamp()).toBe('ON'); expect(lamp().length).toBe(2); });\n" }, false);
await refused('the repair skips the test', { test: "test.skip('the lamp is on', () => { expect(lamp()).toBe('on'); expect(lamp().length).toBe(2); });\n" }, false);
await refused('a main without the landing', { early: true }, false);
await refused('the test file changed on main after the run', { after: [TEST, "test('the lamp is on', () => {});\n"] }, true);
await refused('an unsealed line', { silent: true, forge: JSON.stringify({ ...line, seal: 'f'.repeat(64) }) });
await refused('a promise that says more', { claim: 'The lamp is on and its colour is warm' }, true);
await refused('the scene has no green run', { red: true });
for (const title of ['The payment lamp', 'The password lamp', 'The permission of the lamp', 'The deletion of the lamp', 'The customer lamp']) await refused(title, { title });
await refused('a guarded file', { files: ['src/billing/payment.ts', TEST, module] });
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-REAL-RUN-ON-MAIN-PROVES-A-GONE-FAULT',
  title: 'The run of a recorded red test on main, on two servers, proves the row that says it is gone, and nothing weaker does',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 240_000 });
    ctx.recorder.event('main-run-record', { seed: ctx.seed, status: r.status });
    return r.status === 0 ? { ok: true } : { ok: false, reason: 'a run was read wrongly', diff: `${r.stdout.slice(-1500)}\n${r.stderr.slice(-3000)}` };
  },
}];
