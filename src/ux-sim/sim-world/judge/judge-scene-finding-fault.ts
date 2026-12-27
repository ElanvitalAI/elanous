import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import type { GoneAnswer } from '../../../kit/requirement-judge/finding-gone.js';
import { liveFindingProof, type FindingProofRequest } from '../../../kit/requirement-judge/finding-proof-live.js';
import { checkUndo } from '../../../kit/requirement-judge/finding-proof.js';
import { contractReviewAtLanded } from '../../../kit/requirement-judge/contract-review.js';
import type { SimWorldScenario } from '../types.js';

const EMPTY = 'An empty name is saved. Refuse it in src/names.ts.', LONG = 'A long name is cut without a word. Report it.', LOGGED = 'Every name is written to the log. Stop that in src/names.ts.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SCENE-FINDING-FAULT',
  title: 'A weak-scene finding closes only with evidence of its defect',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'later-repair'), repo = join(root, 'repo'), state = join(root, 'state'), pr = 9_000_011, fixer = 9_000_012, other = 9_000_013, cutter = 9_000_014;
    try {
      const git = gitAt(repo);
      const sh = (...args: string[]): string => { const r = git(args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
      mkdirSync(join(repo, 'src/ux-sim/worlds/packs/supervisors'), { recursive: true });
      mkdirSync(join(repo, 'src/ux-sim/sim-world'), { recursive: true });
      mkdirSync(join(state, 'review-results'), { recursive: true });
      sh('init', '-q');
      const tree = (lines: readonly string[], more: Record<string, string> = {}): string => {
        for (const [path, text] of Object.entries({ 'src/names.ts': `${lines.join('\n')}\n`, ...more })) writeFileSync(join(repo, path), text);
        sh('add', '.');
        return sh('write-tree');
      };
      const commit = (of: string, message: string, parent?: string): string =>
        sh('-c', 'user.name=sim', '-c', 'user.email=sim@example.test', 'commit-tree', of, ...(parent ? ['-p', parent] : []), '-m', message);
      const refuse = "  if (!name) throw new Error('empty');", tell = "  if (name.length > 9) warn('cut');", trim = '  name = name.trim();', note = '  log(name);';
      const file = (...fixes: readonly string[]) => ['export function save(name) {', ...fixes, '  store(name);', '}'];
      const base = commit(tree(['// names']), 'base');
      const head = commit(tree(file()), 'work', base), landed = commit(tree(file()), `save names (#${pr})`, base);
      const elsewhere = commit(tree(file(trim, note)), `trim names (#${other})`, landed), otherHead = commit(tree(file(trim, note)), 'trim work', landed);
      const module = 'src/ux-sim/sim-world/names-repair.ts';
      const pack = { 'src/ux-sim/worlds/packs/supervisors/names.yaml': `schema: 1\nscenarios:\n  - id: names-repair\n    module: ${module}\n`, [module]: `import { save } from '../../names';
let stored = false;
(globalThis as any).store = () => { stored = true; };
(globalThis as any).log = () => {};
(globalThis as any).warn = () => {};
let error: unknown;
try { save(''); } catch (e) { error = e; }
if (!error && stored) { console.error('FAIL names seed 1 legacy=regression graph=regression 3ms · expected refused, observed saved'); process.exitCode = 1; }
else if (!(error instanceof Error) || error.message !== 'empty' || stored) { console.error('unexpected error or storage'); process.exitCode = 2; }
else console.log('GREEN names');
` };
      const fixed = commit(tree(file(trim, note, refuse, tell), pack), `Repair open review findings of #${pr} (#${fixer})`, elsewhere);
      const fixHead = commit(tree(file(trim, note, refuse, tell), pack), 'repair work', elsewhere);
      // A repair that only takes a wrong line out.
      const cut = commit(tree(file(trim, refuse, tell), pack), `Stop writing names to the log (#${cutter})`, fixed), cutHead = commit(tree(file(trim, refuse, tell), pack), 'stop logging', fixed);
      sh('update-ref', 'refs/remotes/origin/main', fixed);
      const undo = (...lines: string[]) => `${sh('diff', '--no-color', fixed, tree(lines, pack))}\n`;
      const review = (of: number, at: string, row: Record<string, unknown>, minute = 1_000) => {
        const path = join(state, 'review-results', `pr-${of}-${at.slice(0, 12)}.json`);
        writeFileSync(path, `${JSON.stringify({ reviewed: true, headCommit: at, mustFix: [], securityFindings: [], findings: [], ...row })}\n`);
        utimesSync(path, minute, minute);
      };
      const open = (security: readonly string[] = []) => review(pr, head, { verdict: 'FAIL', mustFix: [EMPTY, LONG], securityFindings: security, findings: [{ text: EMPTY, class: 'core' }, { text: LONG, class: 'core' }] });
      const answered = (must: readonly string[] = []) => review(fixer, fixHead, { verdict: must.length ? 'FAIL' : 'WARN', mustFix: must });
      open(); answered(); review(other, otherHead, { verdict: 'PASS' });
      const clear = () => contractReviewAtLanded(state, pr, head, { repo, sceneRegistered: () => true }).reviewCoreClear;

      let runs = 0, asked: string[] = [], brain = 'acp:claude/opus', said: Partial<GoneAnswer> = {}, restricted = false, realDispatch = false;
      const answers = (id: string, question: string): GoneAnswer => {
        const guard = question.includes(EMPTY) ? refuse : tell, line = 7;
        const at = sh('show', `${fixed}:src/names.ts`).split('\n').indexOf(guard) + 1;
        return { id, answer: 'gone', now: { file: 'src/names.ts', line: at, text: guard }, fix: { file: 'src/names.ts', line: at, text: guard }, scene_shows: 'yes',
          scene_line: { file: module, line, text: pack[module]!.split('\n')[line - 1]! }, red_says: 'expected refused, observed saved', missing: '', why: 'the guard stands', ...said };
      };
      const prove = (change: Partial<FindingProofRequest>, watch = refuse, scenes = ['supervisors/cell'], bad = '\0') => liveFindingProof(state, { version: '0.9.1', cell: 'SIM-CELL', pr, landed, finding: 1, scene: 'supervisors/names-repair',
        undo: undo(...file(trim, note, tell)), repair: { pr: fixer, landed: fixed, makers: ['gpt-maker'] }, ...change }, { repo, scenesOf: () => scenes, restricted: () => restricted, hosts: () => ({ local: 'sim-hq', test: ['sim-test'] }),
        reviewer: async (makers) => { assert.ok(makers.has('gpt') || makers.has('claude')); return { brain, ask: async (question) => {
          asked.push(question);
          const id = /=== FINDING ([0-9a-f]{12}) /u.exec(question)![1]!;
          return { text: JSON.stringify({ schema: 'finding-gone@1', answers: [answers(id, question)] }) };
        } }; },
        dispatch: (request) => {
          runs++;
          if (realDispatch) {
            const result = executeNamesScene(request.commit);
            return { kind: 'ran', rc: result.rc, receipt: null, outputTail: result.out };
          }
          const text = sh('show', `${request.commit}:src/names.ts`), good = text.includes(watch) && !text.includes(bad);
          return { kind: 'ran', rc: good ? 0 : 1, receipt: null, outputTail: good ? 'GREEN names' : 'FAIL names seed 1 legacy=regression graph=regression 3ms\n  C1: expected refused, observed saved' };
        } });
      const refused = async (why: RegExp, ran: number, ...args: Parameters<typeof prove>) => {
        const before = runs, result = await prove(...args);
        const answer = 'refused' in result ? result.refused : 'accepted';
        assert.ok(why.test(answer), `${why} got ${answer}`);
        assert.equal(runs - before, ran, `${why} test runs`);
      };

      // Execute the actual scene at each tree, rather than inferring its result from source text.
      // The prior scene's dispatch fabricated both outcomes even when the scene could not run.
      const executeNamesScene = (commit: string) => {
        const checkout = join(root, `run-${commit}`);
        mkdirSync(join(checkout, 'src/ux-sim/sim-world'), { recursive: true });
        writeFileSync(join(checkout, 'src/names.ts'), `${sh('show', `${commit}:src/names.ts`)}\n`);
        writeFileSync(join(checkout, module), `${sh('show', `${commit}:${module}`)}\n`);
        const result = Bun.spawnSync([process.execPath, join(checkout, module)], { cwd: checkout, stdout: 'pipe', stderr: 'pipe' });
        return { rc: result.exitCode, out: result.stdout.toString() + result.stderr.toString() };
      };
      const realGreen = executeNamesScene(fixed);
      assert.equal(realGreen.rc, 0, `the actual repaired scene must run: ${realGreen.out}`);
      const defective = commit(tree(file(trim, note, tell), pack), 'reintroduce empty-name defect', fixed);
      const realRed = executeNamesScene(defective);
      assert.equal(realRed.rc, 1, `the actual defective scene must fail: ${realRed.out}`);
      assert.ok(realRed.out.includes('expected refused, observed saved'), 'the actual scene identifies the empty-name defect');

      // A non-core weak-proof finding still holds the cell and must be selectable for a later proof.
      const weak = `증명 부족: ${EMPTY} The scene never tries it.`;
      review(pr, head, { verdict: 'WARN', findings: [{ text: weak, class: 'edge' }] });
      assert.equal(clear(), false, 'weak scene holds the cell');
      answered();
      review(fixer, fixHead, { verdict: 'WARN', findings: [{ text: '증명 부족: Repair scene never tries a blank name.', class: 'edge' }] });
      await refused(/still has open core findings/, 0, {});
      answered();
      said = { answer: 'cannot-tell' };
      await refused(/says cannot-tell/, 2, {});
      assert.equal(clear(), false, 'doubt cannot close the weak scene finding');
      said = {};
      realDispatch = true;
      const weakProof = await prove({});
      realDispatch = false;
      assert.ok('row' in weakProof, JSON.stringify(weakProof));
      assert.equal(clear(), true, 'a proven repair closes the weak scene finding');
      rmSync(join(state, 'finding-proofs'), { recursive: true, force: true });
      open(); answered();

      assert.equal(clear(), false, 'both findings are open');
      await refused(/No such fixed core finding/, 0, { repair: undefined });
      await refused(/not on main after/, 0, { repair: { pr, landed, makers: ['gpt'] } });
      await refused(/not the one of/, 0, { repair: { pr: other, landed: fixed, makers: ['gpt'] } });
      await refused(/not a scene of/, 0, { scene: 'supervisors/unrelated' });
      await refused(/not part of the fix/, 0, { undo: undo(...file(note, refuse, tell)) });
      restricted = true; // a security, money, deletion or customer cell
      await refused(/removes the whole change/, 0, { undo: undo(...file(trim, note)) });
      restricted = false;
      await refused(/does not turn red/, 2, {}, 'store(name);');
      answered(['The repair lets a blank name through.']);
      await refused(/still has open core findings/, 0, {});
      // A newer review of another head says nothing about the change that landed.
      answered(); rmSync(join(state, 'review-results', `pr-${fixer}-${fixHead.slice(0, 12)}.json`)); review(fixer, otherHead, { verdict: 'PASS' }, 2_000);
      await refused(/no finished review of the landed change/, 0, {});
      answered(); review(pr, otherHead, { verdict: 'FAIL', mustFix: ['A finding of another head.'] }, 2_000);
      await refused(/not a scene of/, 0, { scene: 'supervisors/unrelated' });
      // The list names one open finding and the must-fix lines name a second one: both count.
      review(pr, head, { verdict: 'FAIL', mustFix: [EMPTY, LONG], findings: [{ text: EMPTY, class: 'core' }] });
      restricted = true; // a security, money, deletion or customer cell
      await refused(/removes the whole change/, 0, { undo: undo(...file(trim, note)) });
      restricted = false;
      review(fixer, fixHead, { verdict: 'FAIL', mustFix: [LONG], findings: [{ text: EMPTY, class: 'core', fixed: true }] });
      await refused(/still has open core findings/, 0, {});
      answered(); open(['A token is written to the log.']);
      await refused(/formal review/, 0, {});
      open();
      assert.equal(clear(), false, 'a refusal records nothing');

      // Red on undo shows that the scene guards the line. Whether the finding is gone is the reviewer's word, checked against the code.
      said = { answer: 'other-repair', why: 'the name is trimmed elsewhere' };
      await refused(/says other-repair/, 2, {});
      said = { answer: 'still-there', why: 'a blank name still passes' };
      await refused(/says still-there/, 2, {});
      said = { answer: 'cannot-tell', missing: 'store in src/store.ts' }; asked = [];
      await refused(/says cannot-tell/, 2, {});
      assert.equal(asked.length, 2, 'one more question with what was missing');
      said = { now: { file: 'src/names.ts', line: 4, text: "  if (name === '') return;" } };
      await refused(/quotes code that is not on main/, 2, {});
      said = { fix: { file: 'src/names.ts', line: 2, text: trim } };
      await refused(/quotes no given repair line/, 2, {});
      said = { scene_shows: 'no' };
      await refused(/does not see supervisors\/names-repair drive/, 2, {});
      said = {}; asked = []; brain = 'acp:codex/gpt-reviewer';
      await refused(/gpt made the repair/, 2, {});
      brain = 'acp:claude/opus';
      await refused(/is unknown/, 2, { repair: { pr: fixer, landed: fixed, makers: ['agy'] } });
      await refused(/not named/, 2, { repair: { pr: fixer, landed: fixed, makers: [] } });
      assert.equal(clear(), false, 'no other answer closes a finding');

      // The red result has to say what the finding says, in its own words.
      for (const red_says of ['', 'FAIL', 'names-repair', 'FAIL names-repair seed 1 legacy=regression graph=regression 3ms ·', 'C1: expected']) {
        said = { red_says };
        await refused(/quotes too little of the red result/, 2, {});
      }
      said = { red_says: 'the name is too long' };
      await refused(/does not find the finding in the red result/, 2, {});
      said = {};
      // A whole repair proves one finding, and then nothing else, on this pull request or on another one.
      const entire = undo(...file(trim, note));
      const alone = await prove({ undo: entire });
      assert.ok('row' in alone && alone.row.fixLines.length === 2, JSON.stringify(alone));
      assert.ok(asked.at(-1)!.includes('observed saved') && alone.row.red.output!.includes(alone.row.check!.answer.red_says), 'the reviewer reads the red result, and the row keeps it');
      await refused(/removes the whole change/, 0, { finding: 2, undo: entire });
      await refused(/already prove another finding/, 0, { finding: 2, undo: undo(...file(trim, note, refuse)) }, tell);
      const proofs = join(state, 'finding-proofs'), own = join(proofs, readdirSync(proofs)[0]!), text = readFileSync(own, 'utf8');
      rmSync(own); writeFileSync(join(proofs, `pr-${other}-${otherHead}.jsonl`), text.replaceAll(`"pr":${pr},`, `"pr":${other},`).replaceAll(head, otherHead));
      await refused(/removes the whole change/, 0, { undo: entire });
      rmSync(proofs, { recursive: true });
      assert.equal(clear(), false, 'nothing is left of it');

      const first = await prove({});
      assert.ok('row' in first, JSON.stringify(first));
      assert.deepEqual([first.row.check?.brain, first.row.check?.makers, first.row.check?.commit], ['acp:claude/opus', ['gpt'], fixed]);
      assert.ok(asked.at(-1)!.includes(EMPTY) && asked.at(-1)!.includes(`put in: ${refuse}`) && !asked.at(-1)!.includes(LONG), 'the question carries the words and the repair lines');
      assert.deepEqual([first.row.repairedBy, first.row.fixLines], [{ pr: fixer, landed: fixed }, [{ file: 'src/names.ts', line: 4, text: refuse }]]);
      assert.equal(clear(), false, 'the other finding is still open');
      await refused(/already prove another finding/, 0, { finding: 2 });
      const second = await prove({ finding: 2, undo: undo(...file(trim, note, refuse)) }, tell);
      assert.ok('row' in second, JSON.stringify(second));
      assert.equal(clear(), true, 'each open finding has its own proven repair');
      // #51502: a reviewer name and verdict without the question digest is not an answer to this finding.
      const proofDir = join(state, 'finding-proofs'), proofPath = join(proofDir, readdirSync(proofDir)[0]!), intact = readFileSync(proofPath, 'utf8');
      writeFileSync(proofPath, intact.split('\n').filter(Boolean).map((line) => {
        const row = JSON.parse(line);
        return JSON.stringify({ ...row, check: { ...row.check, asked: '' } });
      }).join('\n') + '\n');
      assert.equal(clear(), false, 'a reviewer verdict without the question digest closes nothing');
      writeFileSync(proofPath, intact);
      assert.equal(clear(), true, 'restoring the complete answers closes both findings');
      // Each independent part of the stored answer is required, not merely a present check object.
      for (const [label, change] of [
        ['reviewer', (row: any) => ({ ...row, check: { ...row.check, brain: '' } })],
        ['verdict', (row: any) => ({ ...row, check: { ...row.check, answer: { ...row.check.answer, answer: 'cannot-tell' } } })],
        ['commit', (row: any) => ({ ...row, check: { ...row.check, commit: 'other' } })],
        ['repair', (row: any) => ({ ...row, repairedBy: undefined })],
      ] as const) {
        writeFileSync(proofPath, intact.split('\n').filter(Boolean).map((line) => JSON.stringify(change(JSON.parse(line)))).join('\n') + '\n');
        assert.equal(clear(), false, `a missing or invalid ${label} closes nothing`);
        writeFileSync(proofPath, intact);
        assert.equal(clear(), true, `restoring ${label} closes the findings`);
      }
      // A row without the reviewer's word closes nothing.
      const folder = join(state, 'finding-proofs'), ledger = join(folder, readdirSync(folder)[0]!), rows = readFileSync(ledger, 'utf8');
      writeFileSync(ledger, rows.split('\n').filter(Boolean).map((line) => JSON.stringify({ ...JSON.parse(line), check: undefined })).join('\n') + '\n');
      assert.equal(clear(), false, 'a proof without an answer');
      writeFileSync(ledger, rows);
      open(['A token is written to the log.']);
      assert.equal(clear(), false, 'a security finding still holds the cell');

      // A single open finding of a restricted cell gets no whole repair either.
      review(pr, head, { verdict: 'FAIL', mustFix: [EMPTY], findings: [{ text: EMPTY, class: 'core' }] }); restricted = true;
      await refused(/removes the whole change/, 0, { undo: undo(...file(trim, note)) });
      restricted = false; open();

      // The undo of a repair that only took a line out puts that line back.
      const lined = checkUndo(git, `${sh('diff', '--no-color', cut, tree(file(trim, note, refuse, tell), pack))}\n`, { from: `${cut}^1`, landed: cut, musts: 1, wholeChange: true });
      assert.deepEqual('fixLines' in lined ? lined.fixLines : lined, [{ file: 'src/names.ts', line: 3, text: note, gone: true }]);
      const whole = checkUndo(git, `${sh('diff', '--no-color', cut, tree(file(trim, note, refuse, tell), pack))}\n`, { from: `${cut}^1`, landed: cut, musts: 2 });
      assert.match('refused' in whole ? whole.refused : 'accepted', /whole change/);
      // The same through the live path: the line comes back, the scene turns red, a reviewer answers, and only then the finding closes.
      sh('update-ref', 'refs/remotes/origin/main', cut);
      review(other, otherHead, { verdict: 'FAIL', mustFix: [LOGGED] }); review(cutter, cutHead, { verdict: 'PASS' });
      const logged = () => contractReviewAtLanded(state, other, otherHead, { repo, sceneRegistered: () => true }).reviewCoreClear;
      const stop = (watchFor = note): Parameters<typeof prove> => [{ pr: other, landed: elsewhere, undo: `${sh('diff', '--no-color', cut, tree(file(trim, note, refuse, tell), pack))}\n`,
        repair: { pr: cutter, landed: cut, makers: ['gpt-maker'] } }, trim, ['supervisors/names-repair'], watchFor];
      const quotes = { now: { file: 'src/names.ts', line: 2, text: trim }, fix: { file: 'src/names.ts', line: 3, text: note } };
      assert.equal(logged(), false, 'the logging is open');
      said = quotes;
      await refused(/does not turn red/, 2, ...stop('\0'));
      said = { ...quotes, answer: 'still-there', why: 'the caller logs it too' };
      await refused(/says still-there/, 2, ...stop());
      said = { ...quotes, fix: { file: 'src/names.ts', line: 3, text: refuse } };
      await refused(/quotes no given repair line/, 2, ...stop());
      assert.equal(logged(), false, 'no refusal closes it');
      said = quotes;
      const third = await prove(...stop());
      assert.ok('row' in third, JSON.stringify(third));
      assert.ok(asked.at(-1)!.includes(LOGGED) && asked.at(-1)!.includes(`taken out: ${note}`), 'the question names the line that was taken out');
      assert.deepEqual([third.row.fixLines, third.row.check?.answer.answer], [[{ file: 'src/names.ts', line: 3, text: note, gone: true }], 'gone']);
      assert.equal(logged(), true, 'a repair that only takes a line out closes its finding');
      ctx.recorder.event('later-repair', { proven: 3 });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'later repair', diff: String(error) };
    }
  },
}];
