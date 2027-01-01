import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
// Shipped command -> saved record -> one real judge tick. Only the reviewer and external PR/receipt facts are scripted.
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { judgeCellInput, type ChecklistItem } from '../../../release-loop/checklist.js';
import { contractHash, writeProofRecord, type SceneResult } from '../../../kit/cell-proof/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { StageRow } from '../../../kit/stage-ledger/index.js';
import type { CellReviewRecord } from '../../../agent-substrate/cell-review-record.js';
import { judgeCellReview, cellReviewHistory } from '../../../kit/requirement-judge/contract-review.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'CELL-REVIEW-ANSWERS-EACH-ROW';
const fileFor = (pr: number) => pr === 101 ? 'src/kit/requirement-judge/contract-evidence.ts' : `src/ordinary-${pr}.ts`;
const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'A pool without a free host skips the loan', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A side-branch head was squashed on main', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'The shipped review is read by a judge tick', proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID,
  title: 'The shipped cell review and judge measure the same squash landings, completion rows and old findings',
  async run(ctx) {
    const scratch = isInsideOpsRoot(ctx.universeRoot) ? (isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir()) : ctx.universeRoot;
    const root = mkdtempSync(join(scratch, 'cell-command-judge-'));
    const repo = join(root, 'repo'), seed = join(root, 'seed');
    const source = resolve(import.meta.dir, '../../../..');
    const failures: string[] = [];
    const equal = (part: string, expected: unknown, actual: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    const childEnv: NodeJS.ProcessEnv = { ...process.env, TMPDIR: root };
    delete childEnv.ELANOUS_CONFIG_DIR;
    try {
      mkdirSync(repo); mkdirSync(seed);
      const git = (...args: string[]) => {
        // source: #55110
        const out = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 10_000, env: childEnv });
        if (out.status !== 0) throw Error(`fixture git ${args[0]}: ${out.stderr}`);
        return out.stdout.trim();
      };
      const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
      const commit = (message: string) => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
      git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
      put('src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml', 'schema: 1\nworld: supervisors\nscenarios:\n  - id: SETTLED-FORMULA-ONE\n    module: src/ux-sim/sim-world/supervisors/settled-formula-one.ts\n');
      put('src/ux-sim/sim-world/supervisors/settled-formula-one.ts', "if (loans.length) throw new Error('no loan without a free host');\n");
      put('base.txt', 'base\n'); const base = commit('base');
      const landings: { pr: number; landing: string; head: string }[] = [];
      for (const pr of [101, 102, 103]) {
        git('checkout', '-qb', `pr-${pr}`); put(fileFor(pr), pr === 101 ? 'export function ordinary101(free: boolean) { if (!free) return \"loan\"; return \"skip\"; }\n' : `export function ordinary${pr}() { return true; }\n`);
        const head = commit(`proposed ${pr}`); git('checkout', '-q', 'main'); git('merge', '--squash', `pr-${pr}`);
        const landing = commit(`ordinary (#${pr})`); landings.push({ pr, head, landing });
        // source: #55110
        const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', head, landing], { cwd: repo, timeout: 10_000, env: childEnv });
        equal(`E1.PR-${pr}-head-is-not-on-main`, 1, ancestry.status);
      }
      const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
      const setup = join(root, 'board.ts');
      writeFileSync(setup, `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from ${JSON.stringify(join(source, 'src/elanous-config-dir.ts'))};
import { add } from ${JSON.stringify(join(source, 'src/release-loop/feature-store.ts'))};
import { listChecklist, setItem } from ${JSON.stringify(join(source, 'src/release-loop/checklist.ts'))};
const root = process.env.ELANOUS_STATE_DIR!; setElanousConfigDir(root);
const contract = ${JSON.stringify(contract)};
if (process.argv[2] === 'change') setItem('0.4.27','CELL',{doneCriterion:'A changed completion promise'},'scene');
else for (const id of ['CELL','HEALTHY']) add('0.4.27',{id,title:id,status:'yellow',contract:id === 'CELL' ? contract : {...contract,core:[{...contract.core[0],claim:'The neighbor keeps its own independent result'}],edges:[{...contract.edges[0],case:'Its neighbor has a saved record'}],universe:[{...contract.universe[0],event:'Sign without a cell review'}]},doneCriterion:id === 'CELL' ? 'An ordinary call keeps its promised result' : 'The healthy neighbor signs on its PR reviews',evidence:'#101 #102 #103\\nE4 test 층 — runId ${ID} · 칸 '+id+' · 명령: bun test ./src/kit/requirement-judge/cell-review-measure.test.ts · rc 0',updatedAt:'2026-12-24T00:00:00Z',updatedBy:'scene'},'0.4.26','0.4.27');
writeFileSync(join(root,'rows.json'),JSON.stringify(listChecklist('0.4.27',root).items));
`);
      const board = (state: string, change = false) => {
        // source: #55110
        const out = spawnSync(process.execPath, [setup, ...(change ? ['change'] : [])], { cwd: repo, encoding: 'utf8', timeout: 30_000,
          env: { ...childEnv, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
        if (out.status !== 0) throw Error(`board: ${out.stderr}`);
      };
      board(seed);
      mkdirSync(join(seed, 'stage-ledger')); mkdirSync(join(seed, 'review-results')); mkdirSync(join(seed, 'land-graph'));
      writeFileSync(join(seed, 'land-graph/ledger.jsonl'), landings.map(l => JSON.stringify({ event: 'landed', pr: l.pr, head: l.head })).join('\n') + '\n');
      const ledger = (state: string, suffix: string, pr: number, head: string, id: string, text: string, at: string) => {
        const row: StageRow = { stage: 'review', id: `${pr}-${id}`, subject: `${pr}@${head}`, phase: 'result', actor: 'SCENE', path: 'other', reason: 'review', at,
          meta: { state: 'result', reviewed: true, verdict: 'fail', must: [text], findings: [{ id, text, class: 'core' }] } };
        appendFileSync(join(state, `stage-ledger/review.jsonl${suffix}`), JSON.stringify(row) + '\n');
      };
      ledger(seed, '.1', 101, base, 'a-rotated', 'rotated old finding', '2026-12-24T00:00:00Z');
      ledger(seed, '', 102, landings[1]!.head, 'b-live', 'live old finding', '2026-12-24T01:00:00Z');
      // One finding is present in both the archived ledger and an id-less saved projection.
      writeFileSync(join(seed, 'review-results/pr-101-copy.json'), JSON.stringify({ pr: 101, headCommit: base, reviewed: true, at: '2026-12-24T00:00:00Z',
        mustFix: ['rotated old finding'], findings: [{ class: 'core', text: 'rotated old finding' }] }));
      writeFileSync(join(seed, 'review-results/pr-103-saved.json'), JSON.stringify({ pr: 103, headCommit: landings[2]!.head, reviewed: true, at: '2026-12-24T02:00:00Z',
        findings: [{ id: 'c-saved', class: 'core', text: 'saved old finding' }] }));
      const command = (name: string, still = false) => {
        const state = join(root, name); cpSync(seed, state, { recursive: true });
        const capture = join(state, 'model.jsonl');
        const response = 'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none\nROW C1: kept src/kit/requirement-judge/contract-evidence.ts:1\nROW E1: kept src/ordinary-102.ts:1\nROW U1: kept src/ordinary-103.ts:1\n' + [1, 2, 3].map(n => `OLD ${n}: ${still && n === 1 ? 'still there' : `gone ${fileFor(100 + n)}:1`}`).join('\n');
        const out = spawnElanousSync([`--test=${state}`, '--config-dir', state, 'self', 'review', '--cell', 'CELL', '--model', 'gpt-6-sol', '--save', 'cell', '--json'],
          // source: #55110
          { cwd: repo, stateDir: state, encoding: 'utf8', timeout: 45_000, env: { ...childEnv, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit',
            ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', ELANOUS_TEST_FAKE_LLM_RESPONSE: response,
            ELANOUS_TEST_FAKE_LLM_SCRIPT: '', ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: '', ELANOUS_TEST_FAKE_LLM_CAPTURE: capture } });
        equal(`${name}.command-exit`, 0, out.status);
        const calls: unknown[] = existsSync(capture) ? readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
        equal(`${name}.reviewer-calls`, 1, calls.length);
        const files = readdirSync(join(state, 'review-results')).filter(f => f.startsWith('cell-'));
        equal(`${name}.saved-record`, [`cell-CELL-${main.slice(0, 12)}.json`], files);
        if (files.length !== 1) throw Error(`command did not save: ${out.stdout} ${out.stderr}`);
        const record = JSON.parse(readFileSync(join(state, 'review-results', files[0]!), 'utf8')) as CellReviewRecord;
        equal(`${name}.squash-landings`, landings.map(({ pr, landing }) => ({ pr, landing })), record.landings);
        equal(`${name}.ordered-old-ids`, ['101:a-rotated', '102:b-live', '103:c-saved'], record.oldFindings.map(f => f.id));
        return state;
      };
      command('good');
      const rowLines = ['ROW C1: kept src/kit/requirement-judge/contract-evidence.ts:1', 'ROW E1: kept src/ordinary-102.ts:1', 'ROW U1: kept src/ordinary-103.ts:1'];
      const oldLines = [1, 2, 3].map(n => `OLD ${n}: gone ${fileFor(100 + n)}:1`).join('\n');
      const exercise = (name: string, rows: string[], verdict = 'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none', prepare?: (state: string) => void) => {
        const state = join(root, `rows-${name}`); cpSync(seed, state, { recursive: true }); prepare?.(state);
        const capture = join(state, 'capture.jsonl');
        const response = [verdict, ...rows, oldLines].join('\n');
        const out = spawnElanousSync([`--test=${state}`, '--config-dir', state, 'self', 'review', '--cell', 'CELL', '--model', 'gpt-6-sol', '--save', 'cell', '--json'],
          // source: #55110
          { cwd: repo, stateDir: state, encoding: 'utf8', timeout: 45_000, env: { ...childEnv, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit',
            ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', ELANOUS_TEST_FAKE_LLM_RESPONSE: response,
            ELANOUS_TEST_FAKE_LLM_SCRIPT: '', ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: '', ELANOUS_TEST_FAKE_LLM_CAPTURE: capture } });
        const saved = readdirSync(join(state, 'review-results')).filter(f => f.startsWith('cell-'));
        const calls = readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        return {state, saved, out, prompt: calls.map(c => c.messages.map((m: {content: string}) => m.content).join('\n')).join('\n')};
      };
      const answerJudge = (state: string) => {
        const item = (JSON.parse(readFileSync(join(state, 'rows.json'), 'utf8')) as ChecklistItem[]).find(r => r.id === 'CELL')!;
        return judgeCellReview({stateRoot: state, repo, main, cell: 'CELL', row: judgeCellInput(item), history: cellReviewHistory(repo, main)});
      };
      const kept = exercise('kept', rowLines);
      equal('rows.kept-command', 0, kept.out.status);
      equal('rows.kept-clear', true, answerJudge(kept.state)?.clear);
      for (const id of ['C1', 'E1', 'U1']) equal(`question.${id}.once`, 1, (kept.prompt.match(new RegExp(`"id":"${id}"`, 'g')) ?? []).length);
      equal('question.ordinary-row-instruction', true, kept.prompt.includes('Judge the row alone, in ordinary use.'));
      equal('question.answer-format', true, kept.prompt.includes('ROW <id>: kept <path>:<line> or ROW <id>: broken <path>:<line> <one sentence>'));
      const broken = exercise('broken', ['ROW C1: broken src/kit/requirement-judge/contract-evidence.ts:1 The main condition is reversed.', ...rowLines.slice(1)], 'VERDICT: WARN\nMUST-FIX: none\nSHOULD-FIX:\n- [edge] The main condition is reversed.\ncoreClear: true');
      const brokenResult = answerJudge(broken.state);
      equal('broken.reversed-condition-in-question', true, broken.prompt.includes('if (!free) return \"loan\"'));
      equal('broken.command', 0, broken.out.status); equal('broken.clear', false, brokenResult?.clear); equal('broken.blocking', true, brokenResult?.blocking);
      equal('broken.reason', true, brokenResult?.reasons.join(' ').includes('The main condition is reversed.'));
      // The scene of the cell and what it said stand beside the code, and the record says so.
      equal('no-scene.not-in-question', false, kept.prompt.includes('The scene of this cell, as it ran'));
      const ran = (green: boolean, line = ''): SceneResult => ({ scene: 'supervisors/SETTLED-FORMULA-ONE', green, crash: false, line, seconds: 1 });
      const shown = exercise('with-scene', rowLines, undefined, state => writeProofRecord(state, { v: 1, kind: 'proof', cell: 'CELL', version: '0.4.27', contractHash: contractHash(contract), pr: 101, commit: landings[0]!.landing, parent: base, main, scenes: ['supervisors/SETTLED-FORMULA-ONE'],
        reverted: [fileFor(101)], kept: [], with: [ran(true)], without: [ran(false, 'a loan stood without a free host')], onmain: [ran(true)], outcome: 'proved', cause: '', seconds: 1, askHash: 'a', at: '2026-12-31T00:00:00.000Z' }));
      equal('with-scene.question', [true, true], [shown.prompt.includes('red: a loan stood without a free host'), shown.prompt.includes('no loan without a free host')]);
      equal('with-scene.record', ['2026-12-31T00:00:00.000Z', undefined], [shown, kept].map(x => (JSON.parse(readFileSync(join(x.state, 'review-results', x.saved[0]!), 'utf8')) as CellReviewRecord).sceneShown));
      const invalid: Record<string, string[]> = {
        missing: rowLines.slice(1), doubled: [...rowLines, rowLines[0]!], extra: [...rowLines, 'ROW X1: kept src/ordinary-102.ts:1'],
        malformed: ['ROW C1: broken src/ordinary-102.ts:1', ...rowLines.slice(1)],
        unknown: ['ROW C1: unknown src/ordinary-102.ts:1', ...rowLines.slice(1)],
        zero: ['ROW C1: kept src/ordinary-102.ts:0', ...rowLines.slice(1)],
        path: ['ROW C1: kept absent.ts:1', ...rowLines.slice(1)], line: ['ROW C1: kept src/ordinary-102.ts:99999', ...rowLines.slice(1)],
        phantom: ['ROW C1: kept src/ordinary-102.ts:2', ...rowLines.slice(1)],
        sentences: ['ROW C1: broken src/ordinary-102.ts:1 First fault. Second fault.', ...rowLines.slice(1)],
      };
      for (const [name, rows] of Object.entries(invalid)) { const result = exercise(name, rows); equal(`${name}.not-stored`, [], result.saved); equal(`${name}.refused`, true, result.out.status !== 0); }
      for (const name of ['missing', 'duplicate', 'malformed']) {
        const state = join(root, `bad-record-${name}`); cpSync(kept.state, state, {recursive:true});
        const file = join(state, 'review-results', kept.saved[0]!); const record = JSON.parse(readFileSync(file, 'utf8'));
        if (name === 'missing') record.rowAnswers.pop();
        if (name === 'duplicate') record.rowAnswers[1] = record.rowAnswers[0];
        if (name === 'malformed') record.rowAnswers[0].status = 'unknown';
        writeFileSync(file, JSON.stringify(record));
        equal(`record.${name}.not-clear`, false, answerJudge(state)?.clear);
      }
      const old = join(root, 'old-record'); cpSync(kept.state, old, {recursive:true});
      const oldFile = join(old, 'review-results', kept.saved[0]!); const oldRecord = JSON.parse(readFileSync(oldFile, 'utf8')); delete oldRecord.rowAnswers; oldRecord.verdict = 'fail'; oldRecord.newCoreFindings = ['legacy finding']; writeFileSync(oldFile, JSON.stringify(oldRecord));
      const oldResult = answerJudge(old); equal('old.not-clear', false, oldResult?.clear); equal('old.not-blocking', false, oldResult?.blocking); equal('old.ask-again', true, oldResult?.reasons.join(' ').includes('review must be asked again'));

      ctx.recorder.event('cell-command-judge', { main, landings, failures });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
