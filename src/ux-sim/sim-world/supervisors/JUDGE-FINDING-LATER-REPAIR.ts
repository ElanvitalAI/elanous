import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { GoneAnswer } from '../../../kit/requirement-judge/finding-gone.js';
import { findingProofEligible, liveFindingProof, type FindingProofRequest } from '../../../kit/requirement-judge/finding-proof-live.js';
import { checkUndo, findingProven } from '../../../kit/requirement-judge/finding-proof.js';
import { contractReviewAtLanded } from '../../../kit/requirement-judge/contract-review.js';
import type { SimWorldScenario } from '../types.js';

const EMPTY = 'An empty name is saved. Refuse it in src/names.ts.', LONG = 'A long name is cut without a word. Report it.', LOGGED = 'Every name is written to the log. Stop that in src/names.ts.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-FINDING-LATER-REPAIR',
  title: 'A core finding that was open when its cell landed closes only when its later repair is proven and another brain says it is gone',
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
      const pack = { 'src/ux-sim/worlds/packs/supervisors/names.yaml': `schema: 1\nscenarios:\n  - id: names-repair\n    module: ${module}\n`, [module]: "save('');\nsave('a very long name');\n" };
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

      let runs = 0, asked: string[] = [], brain = 'acp:claude/opus', answeredBrain: string | undefined, missingBrain = false, said: Partial<GoneAnswer> = {}, restricted = false, row: ChecklistItem | undefined, securityPath = false, conversation = 'reader-session', branch: string | null = 'fix/names';
      const answers = (id: string, question: string): GoneAnswer => {
        const guard = question.includes(EMPTY) ? refuse : tell, line = question.includes(EMPTY) ? 1 : 2;
        const at = sh('show', `${fixed}:src/names.ts`).split('\n').indexOf(guard) + 1;
        return { id, answer: 'gone', now: { file: 'src/names.ts', line: at, text: guard }, fix: { file: 'src/names.ts', line: at, text: guard }, scene_shows: 'yes',
          scene_line: { file: module, line, text: pack[module]!.split('\n')[line - 1]! }, red_says: 'expected refused, observed saved', missing: '', why: 'the guard stands', ...said };
      };
      const prove = (change: Partial<FindingProofRequest>, watch = refuse, scenes = ['supervisors/cell'], bad = '\0') => liveFindingProof(state, { version: '0.9.1', cell: 'SIM-CELL', pr, landed, finding: 1, scene: 'supervisors/names-repair',
        undo: undo(...file(trim, note, tell)), repair: { pr: fixer, landed: fixed, makers: ['gpt-maker'] }, ...change }, { repo, scenesOf: () => scenes, restricted: () => restricted, eligible: (_version, _cell, cellPr, cellLanded, repair) => findingProofEligible(row, (args) => { const result = git(args); return securityPath && args[0] === 'diff' && args.includes('--name-only') ? { ...result, stdout: 'src/auth/login.ts\n' } : result; }, cellPr, cellLanded, repair), hosts: () => ({ local: 'sim-hq', test: ['sim-test'] }),
        branchOf: () => branch ? { repo: 'sim/repo', branch } : null,
        reviewer: async (makers) => { assert.ok(makers.has('gpt') || makers.has('claude')); return { brain, ask: async (question) => {
          asked.push(question);
          const id = /=== FINDING ([0-9a-f]{12}) /u.exec(question)![1]!;
          return { text: JSON.stringify({ schema: 'finding-gone@1', answers: [answers(id, question)] }), conversation, ...(missingBrain ? {} : { brain: answeredBrain ?? brain }) };
        } }; },
        dispatch: (request) => {
          runs++;
          const text = sh('show', `${request.commit}:src/names.ts`), good = text.includes(watch) && !text.includes(bad);
          return { kind: 'ran', rc: good ? 0 : 1, receipt: null, outputTail: good ? 'GREEN names' : 'FAIL names seed 1 legacy=regression graph=regression 3ms\n  C1: expected refused, observed saved' };
        } });
      const refused = async (why: RegExp, ran: number, ...args: Parameters<typeof prove>) => {
        const before = runs, result = await prove(...args);
        const answer = 'refused' in result ? result.refused : 'accepted';
        assert.ok(why.test(answer), `${why} got ${answer}`);
        assert.equal(runs - before, ran, `${why} test runs`);
      };

      const unreviewed = join(state, 'finding-proofs', `pr-${pr}-${head}.jsonl`);
      mkdirSync(join(state, 'finding-proofs'), { recursive: true });
      writeFileSync(unreviewed, `${JSON.stringify({ schema: 'finding-proof@1', pr, head, finding: createHash('sha256').update(EMPTY).digest('hex'), green: { rc: 0 }, red: { rc: 1 }, fixLines: [{}], repairedBy: { pr: fixer, landed: fixed } })}\n`);
      assert.equal(findingProven(state, pr, head)({ text: EMPTY, class: 'core' }), false, 'expected an unreviewed repair not to prove a finding; observed proof accepted');
      rmSync(unreviewed);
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
      // The second one is a finding of its own, so it can be proven, and the first stays open.
      const unlisted = await prove({ finding: 2, undo: undo(...file(trim, note, refuse)) }, tell);
      assert.ok('row' in unlisted && asked.at(-1)!.includes(LONG), `a must-fix line that the list does not name is an open finding: ${JSON.stringify(unlisted).slice(0, 200)}`);
      assert.equal(clear(), false, 'the listed finding is still open');
      rmSync(join(state, 'finding-proofs'), { recursive: true });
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
      const makerBrain = brain;
      const contract = (kind: GoalContract['core'][number]['security4'], claim = 'Save a name'): GoalContract => ({ contract: 'goal-contract@1', core: [{ id: 'C1', claim, security4: kind, proof: { kind: 'sim', ref: 'supervisors/names-repair', status: 'exists' } }], edges: [] });
      const cell = (kind: GoalContract['core'][number]['security4'], claim = 'Save a name'): ChecklistItem => ({ id: 'SIM-CELL', title: 'Names', status: 'yellow', updatedAt: '', updatedBy: '', evidence: `#${pr}`, contract: contract(kind, claim) });
      row = { ...cell('none'), evidence: '' }; await refused(/gpt made the repair/, 2, {});
      const request = { repair: { pr: fixer, landed: fixed, makers: ['gpt-maker'] } };
      const mission = (name: string, record: object | string) => { mkdirSync(join(state, 'agent-missions'), { recursive: true }); writeFileSync(join(state, 'agent-missions', `${name}.json`), typeof record === 'string' ? record : JSON.stringify(record)); };
      const made = { missionId: 'm1', agent: 'codex', answeredModel: 'gpt-maker', session: { id: 'maker-session' }, pushScope: { repo: 'sim/repo', branch: 'fix/names', base: 'main' } };
      mission('m0', { missionId: 'm0', agent: 'claude', session: { id: 'other-session' }, pushScope: { repo: 'sim/repo', branch: 'fix/other', base: 'main' } });
      mission('m1', made);
      const check = async (label: string, expected: 'closed' | 'refused') => {
        const result = await prove(request), observed = 'row' in result ? 'closed' : 'refused';
        console.log(`${label}: expected ${expected}, observed ${observed}`);
        assert.equal(observed, expected, `${label}: expected ${expected}, observed ${observed}`);
        if ('row' in result) { assert.equal(result.row.check?.sameCompany, brain.includes('codex')); if (brain.includes('codex')) assert.deepEqual(result.row.check?.conversation, { reader: 'reader-session', makers: ['maker-session'] }); rmSync(join(state, 'finding-proofs'), { recursive: true, force: true }); }
      };
      row = cell('none'); await check('ordinary cell, new conversation', 'closed');
      conversation = 'maker-session'; await check('same conversation', 'refused');
      conversation = ''; await check('missing reader conversation', 'refused');
      conversation = 'reader-session';
      mission('m1', { ...made, session: undefined }); await check('the mission kept no conversation', 'refused');
      mission('m1', '{ broken'); await check('a mission record is unreadable', 'refused');
      rmSync(join(state, 'agent-missions', 'm1.json')); await check('no mission was given this branch', 'refused');
      mission('m1', { ...made, pushScope: { ...made.pushScope, repo: 'fork/repo' } }); await check('the same branch of another repository', 'refused');
      mission('m1', made); branch = null; await check('the branch is not known', 'refused');
      branch = 'fix/names';
      branch = null;
      const noMaker = await prove({ repair: { ...request.repair, conversations: [] } });
      const noMakerObserved = 'row' in noMaker ? 'closed' : 'refused';
      console.log(`missing maker conversation: expected refused, observed ${noMakerObserved}`);
      assert.equal(noMakerObserved, 'refused', `missing maker conversation: expected refused, observed ${noMakerObserved}`);
      branch = 'fix/names';
      for (const [kind, claim] of ([['secret', 'Save a name'], ['authz', 'Save a name'], ['exec-approval', 'Save a name'], ['data-loss', 'Save a name'], ['unknown', 'Save a name'], ['none', 'money'], ['none', 'deletion'], ['none', 'customer']] as const)) {
        row = cell(kind, claim); brain = makerBrain; await check(`${kind} ${claim}, same company`, 'refused');
        brain = 'acp:claude/opus'; await check(`${kind} ${claim}, other company`, 'closed');
      }
      row = cell('none'); securityPath = true; brain = makerBrain; await check('security-4 file, same company', 'refused');
      brain = 'acp:claude/opus'; await check('security-4 file, other company', 'closed');
      securityPath = false; restricted = true; brain = makerBrain; await refused(/gpt made the repair/, 2, request); restricted = false;
      row = undefined; brain = makerBrain; await check('unreadable row, same company', 'refused');
      brain = 'acp:claude/opus'; await check('unreadable row, other company', 'closed');
      brain = makerBrain; rmSync(join(state, 'agent-missions'), { recursive: true });
      await refused(/gpt made the repair/, 2, {});
      brain = 'acp:claude/opus';
      answeredBrain = 'acp:codex/gpt-reviewer';
      await refused(/gpt made the repair/, 2, {});
      answeredBrain = 'unrecognized-actual-model';
      await refused(/its family is unknown/, 2, {});
      answeredBrain = undefined;
      missingBrain = true;
      await refused(/actual reviewer is unknown/, 2, {});
      missingBrain = false;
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

      answeredBrain = 'acp:gemini/gemini-reviewer';
      const first = await prove({});
      assert.ok('row' in first, JSON.stringify(first));
      assert.deepEqual([first.row.check?.brain, first.row.check?.makers, first.row.check?.commit], ['acp:gemini/gemini-reviewer', ['gpt'], fixed], 'expected actual reviewer, makers and main; observed recorded values differ');
      const beforeRepeat = runs;
      const repeated = await prove({});
      assert.deepEqual(repeated, first, `expected the recorded proof on a repeated main and repair; observed ${JSON.stringify(repeated)}`);
      assert.equal(runs, beforeRepeat, `expected ${beforeRepeat} scene runs after a repeat; observed ${runs}`);
      answeredBrain = undefined;
      assert.ok(asked.at(-1)!.includes(EMPTY) && asked.at(-1)!.includes(`put in: ${refuse}`) && !asked.at(-1)!.includes(LONG), 'the question carries the words and the repair lines');
      assert.deepEqual([first.row.repairedBy, first.row.fixLines], [{ pr: fixer, landed: fixed }, [{ file: 'src/names.ts', line: 4, text: refuse }]]);
      assert.equal(clear(), false, 'the other finding is still open');
      await refused(/already prove another finding/, 0, { finding: 2 });
      const second = await prove({ finding: 2, undo: undo(...file(trim, note, refuse)) }, tell);
      assert.ok('row' in second, JSON.stringify(second));
      assert.equal(clear(), true, 'each open finding has its own proven repair');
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
