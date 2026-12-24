import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
// Shipped command -> saved record -> one real judge tick. Only the reviewer and external PR/receipt facts are scripted.
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { judgeCellInput, type ChecklistItem } from '../../../release-loop/checklist.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { StageRow } from '../../../kit/stage-ledger/index.js';
import type { CellReviewRecord } from '../../../agent-substrate/cell-review-record.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'CELL-REVIEW-COMMAND-TO-JUDGE';
const fileFor = (pr: number) => pr === 101 ? 'src/kit/requirement-judge/contract-evidence.ts' : `src/ordinary-${pr}.ts`;
const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'An ordinary call keeps its promised result', security4: 'none', proof }],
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
        const out = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 10_000, env: childEnv });
        if (out.status !== 0) throw Error(`fixture git ${args[0]}: ${out.stderr}`);
        return out.stdout.trim();
      };
      const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
      const commit = (message: string) => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
      git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
      put('base.txt', 'base\n'); const base = commit('base');
      const landings: { pr: number; landing: string; head: string }[] = [];
      for (const pr of [101, 102, 103]) {
        git('checkout', '-qb', `pr-${pr}`); put(fileFor(pr), `export function ordinary${pr}() { return true; }\n`);
        const head = commit(`proposed ${pr}`); git('checkout', '-q', 'main'); git('merge', '--squash', `pr-${pr}`);
        const landing = commit(`ordinary (#${pr})`); landings.push({ pr, head, landing });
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
      const good = command('good');
      const judge = async (state: string, name: string, measuredMain = main) => {
        const rows: CellIn[] = (JSON.parse(readFileSync(join(state, 'rows.json'), 'utf8')) as ChecklistItem[]).map(row => judgeCellInput(row))
          // The neighbor stands on the one pull request whose own review is clear.
          .map(row => row.id === 'HEALTHY' ? { ...row, evidence: (row.evidence ?? '').replace(/#10[23]\b/gu, '') } : row);
        const cells = new Map(rows.map(row => [row.id, row]));
        const facts = new Map<number, PrFacts>(landings.map(({ pr, head }): [number, PrFacts] => [pr, { pr, merged: true, landedHead: head, files: [fileFor(pr)], securityFindings: [],
          binding: { declared: pr === 101 ? ['CELL', 'HEALTHY'] : ['CELL'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, // The reviews of the last two pull requests still name old findings: only the cell review can clear the cell.
          reviewCoreClear: pr === 101, securityClear: true,
          receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [fileFor(pr)], grade: 'L2' } }]));
        const summaries: SimSummaryIn[] = landings.flatMap(({ pr, head }) => [1, 2, 3, 4, 5].map((seed): SimSummaryIn => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-SETTLED-FORMULA-ONE`, summary: {
          scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: 'SETTLED-FORMULA-ONE', engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));
        const ports: ButlerPorts = { memory: fileMemory(join(state, `memory-${name}`)), merged: new Set(facts.keys()), freshFacts: () => facts, readCell: id => cells.get(id) ?? null,
          sign: (id, evidence, _expected, _attribution, commit) => { commit(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }); }); },
          expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
          simSourceAt: (_head, path) => { try { return readFileSync(join(source, path), 'utf8'); } catch { return null; } }, simSummaries: () => summaries,
          doorHoldMs: 0, cellReviewContext: { stateRoot: state, repo, main: measuredMain } };
        const result = await runTick({ now: new Date(), version: '9.9.9', cells: rows, prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
        equal(`${name}.neighbor-without-record-signs (${[...result.signRefused, ...result.notSigned].filter(r => r.cell === 'HEALTHY').map(r => r.why).join(' ')})`, true, result.signed.includes('HEALTHY'));
        const why = [...result.signRefused, ...result.notSigned].filter(r => r.cell === 'CELL').map(r => r.why).join(' ');
        ctx.recorder.event('cell-command-judge.tick', { name, signed: result.signed, why });
        return { signed: result.signed.includes('CELL'), why };
      };
      const clear = await judge(good, 'clear'); equal(`C1.command-record-signs (${clear.why})`, true, clear.signed);
      const still = await judge(command('still', true), 'still'); equal('still-open.unsigned', false, still.signed); equal('still-open.reason', true, still.why.includes('old finding'));
      const changedRows = join(root, 'changed-rows'); cpSync(good, changedRows, { recursive: true }); board(changedRows, true);
      const rows = await judge(changedRows, 'rows'); equal('rows.unsigned', false, rows.signed); equal('rows.reason', true, rows.why.includes('completion rows changed'));
      const newFinding = join(root, 'new-finding'); cpSync(good, newFinding, { recursive: true });
      ledger(newFinding, '', 101, landings[0]!.head, 'new', 'new finding after the cell review', new Date().toISOString());
      const newer = await judge(newFinding, 'new-finding'); equal('new-finding.unsigned', false, newer.signed); equal('new-finding.reason', true, newer.why.includes('old findings differ'));
      const unlanded = await judge(good, 'missing-landing', base); equal('missing-landing.unsigned', false, unlanded.signed); equal('missing-landing.defers', true, unlanded.why.includes('no landing on measured main') && unlanded.why.includes('retry next tick'));
      put('unrelated.txt', 'unrelated\n'); const unrelatedMain = commit('unrelated');
      const unrelated = await judge(good, 'unrelated', unrelatedMain); equal('unrelated.still-signs', true, unrelated.signed);
      put(fileFor(101), 'export function ordinary101() { return false; }\n'); const changedMain = commit('reviewed code changed');
      const code = await judge(good, 'code', changedMain); equal('code.unsigned', false, code.signed); equal('code.reason', true, code.why.includes('reviewed code changed'));
      ctx.recorder.event('cell-command-judge', { main, landings, failures });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
