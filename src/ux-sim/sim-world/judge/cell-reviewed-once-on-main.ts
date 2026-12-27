// CELL-REVIEWED-ONCE-ON-MAIN — A cell of several landings gets one review of its code on main.
// Drives the shipped `eln self review --cell ... --save cell` command and `judge-butler` `runTick` against fake git/LLM/board in ctx.universeRoot.
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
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
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import type { StageRow } from '../../../kit/stage-ledger/index.js';
import type { CellReviewRecord } from '../../../agent-substrate/cell-review-record.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'CELL-REVIEWED-ONCE-ON-MAIN';
const fileFor = (pr: number) => (pr === 101 ? 'src/kit/requirement-judge/contract-evidence.ts' : `src/ordinary-${pr}.ts`);
const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'An ordinary call keeps its promised result', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A side-branch head was squashed on main', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'The shipped review is read by a judge tick', proof }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'A cell of several landings gets one review of its code on main',
    async run(ctx) {
      const scratch = isInsideOpsRoot(ctx.universeRoot) ? (isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir()) : ctx.universeRoot;
      const root = mkdtempSync(join(scratch, 'cell-reviewed-once-'));
      const repo = join(root, 'repo');
      const seed = join(root, 'seed');
      const source = resolve(import.meta.dir, '../../../..');
      const failures: string[] = [];
      const equal = (part: string, expected: unknown, actual: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(actual)) {
          failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
        }
      };
      const childEnv: NodeJS.ProcessEnv = { ...process.env, TMPDIR: root };
      delete childEnv.ELANOUS_CONFIG_DIR;
      delete childEnv.ELANOUS_CAPSULE_PROD_DISPATCH;

      try {
        mkdirSync(repo);
        mkdirSync(seed);
        const git = (...args: string[]) => {
          const out = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 10_000, env: childEnv });
          if (out.status !== 0) throw Error(`fixture git ${args[0]}: ${out.stderr}`);
          return out.stdout.trim();
        };
        const put = (path: string, text: string) => {
          mkdirSync(dirname(join(repo, path)), { recursive: true });
          writeFileSync(join(repo, path), text);
        };
        const commit = (message: string) => {
          git('add', '.');
          git('commit', '-qm', message);
          return git('rev-parse', 'HEAD');
        };

        git('init', '-qb', 'main');
        git('config', 'user.name', 'Scene');
        git('config', 'user.email', 'scene@example.invalid');
        put('base.txt', 'base\n');
        const base = commit('base');

        const landings: { pr: number; landing: string; head: string }[] = [];
        for (const pr of [101, 102, 103]) {
          git('checkout', '-qb', `pr-${pr}`);
          put(fileFor(pr), `export function ordinary${pr}() { return true; }\n`);
          const head = commit(`proposed ${pr}`);
          git('checkout', '-q', 'main');
          git('merge', '--squash', `pr-${pr}`);
          const landing = commit(`ordinary (#${pr})`);
          landings.push({ pr, head, landing });
        }
        const main = git('rev-parse', 'HEAD');
        git('update-ref', 'refs/remotes/origin/main', main);

        const setup = join(root, 'board.ts');
        writeFileSync(
          setup,
          `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from ${JSON.stringify(join(source, 'src/elanous-config-dir.ts'))};
import { add } from ${JSON.stringify(join(source, 'src/release-loop/feature-store.ts'))};
import { listChecklist, setItem } from ${JSON.stringify(join(source, 'src/release-loop/checklist.ts'))};
const root = process.env.ELANOUS_STATE_DIR!;
setElanousConfigDir(root);
const contract = ${JSON.stringify(contract)};
const secContract = { ...contract, core: [{ ...contract.core[0], security4: 'auth' }] };
if (process.argv[2] === 'change') {
  setItem('0.4.27', 'CELL', { doneCriterion: 'A changed completion promise' }, 'scene');
} else {
  for (const id of ['CELL', 'SEC_CELL']) {
    add('0.4.27', {
      id,
      title: id,
      status: 'yellow',
      contract: id === 'SEC_CELL' ? secContract : contract,
      doneCriterion: 'An ordinary call keeps its promised result',
      evidence: '#101 #102 #103\\nE4 test 층 — runId ${ID} · 칸 ' + id + ' · 명령: bun test ./src/kit/requirement-judge/cell-review-measure.test.ts · rc 0',
      updatedAt: '2026-12-24T00:00:00Z',
      updatedBy: 'scene',
    }, '0.4.26', '0.4.27');
  }
}
writeFileSync(join(root, 'rows.json'), JSON.stringify(listChecklist('0.4.27', root).items));
`,
        );

        const board = (state: string, change = false) => {
          const out = spawnSync(process.execPath, [setup, ...(change ? ['change'] : [])], {
            cwd: repo,
            encoding: 'utf8',
            timeout: 30_000,
            env: { ...childEnv, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
          });
          if (out.status !== 0) throw Error(`board: ${out.stderr}`);
        };
        board(seed);

        mkdirSync(join(seed, 'stage-ledger'));
        mkdirSync(join(seed, 'review-results'));
        mkdirSync(join(seed, 'land-graph'));
        writeFileSync(
          join(seed, 'land-graph/ledger.jsonl'),
          landings.map(l => JSON.stringify({ event: 'landed', pr: l.pr, head: l.head })).join('\n') + '\n',
        );

        const ledger = (state: string, suffix: string, pr: number, head: string, id: string, text: string, at: string) => {
          const row: StageRow = {
            stage: 'review',
            id: `${pr}-${id}`,
            subject: `${pr}@${head}`,
            phase: 'result',
            actor: 'SCENE',
            path: 'other',
            reason: 'review',
            at,
            meta: { state: 'result', reviewed: true, verdict: 'fail', must: [text], findings: [{ id, text, class: 'core' }] },
          };
          appendFileSync(join(state, `stage-ledger/review.jsonl${suffix}`), JSON.stringify(row) + '\n');
        };
        ledger(seed, '.1', 101, base, 'a-rotated', 'rotated old finding', '2026-12-24T00:00:00Z');
        ledger(seed, '', 102, landings[1]!.head, 'b-live', 'live old finding', '2026-12-24T01:00:00Z');
        writeFileSync(
          join(seed, 'review-results/pr-103-saved.json'),
          JSON.stringify({
            pr: 103,
            headCommit: landings[2]!.head,
            reviewed: true,
            at: '2026-12-24T02:00:00Z',
            findings: [{ id: 'c-saved', class: 'core', text: 'saved old finding' }],
          }),
        );

        const runReviewCommand = (name: string, cellId: string, response: string, expectExit = 0) => {
          const state = join(root, name);
          cpSync(seed, state, { recursive: true });
          const capture = join(state, 'model.jsonl');
          const out = spawnElanousSync(
            [`--test=${state}`, '--config-dir', state, 'self', 'review', '--cell', cellId, '--model', 'gpt-6-sol', '--save', 'cell', '--json'],
            {
              cwd: repo,
              stateDir: state,
              encoding: 'utf8',
              timeout: 45_000,
              env: {
                ...childEnv,
                ELANOUS_STATE_DIR: state,
                ELANOUS_STATE_DIR_SOURCE: 'explicit',
                ELANOUS_LLM_MODE: 'fake',
                ELANOUS_TEST_FAKE_LLM: '1',
                ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
                ELANOUS_TEST_FAKE_LLM_RESPONSE: response,
                ELANOUS_TEST_FAKE_LLM_SCRIPT: '',
                ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: '',
                ELANOUS_TEST_FAKE_LLM_CAPTURE: capture,
              },
            },
          );
          if (expectExit === 0) {
            equal(`${name}.command-exit`, 0, out.status);
          } else {
            equal(`${name}.command-refused`, true, out.status !== 0);
          }
          const calls: unknown[] = existsSync(capture)
            ? readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s))
            : [];
          const files = readdirSync(join(state, 'review-results')).filter(f => f.startsWith(`cell-${cellId}-`));
          return { state, out, calls, files };
        };

        const rowOk = [
          'ROW C1: kept src/kit/requirement-judge/contract-evidence.ts:1',
          'ROW E1: kept src/ordinary-102.ts:1',
          'ROW U1: kept src/ordinary-103.ts:1',
        ].join('\n');
        const oldGone = [1, 2, 3].map(n => `OLD ${n}: gone ${fileFor(100 + n)}:1`).join('\n');

        // C1 + U1: one review of the code of a cell on one main commit answers all 3 open core findings
        const goodCmd = runReviewCommand('good', 'CELL', `VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none\n${rowOk}\n${oldGone}`);
        equal('U1.single-reviewer-call', 1, goodCmd.calls.length);
        equal('U1.saved-record', [`cell-CELL-${main.slice(0, 12)}.json`], goodCmd.files);
        if (goodCmd.files.length === 1) {
          const rec = JSON.parse(readFileSync(join(goodCmd.state, 'review-results', goodCmd.files[0]!), 'utf8')) as CellReviewRecord;
          equal('C1.all-three-landings', landings.map(({ pr, landing }) => ({ pr, landing })), rec.landings);
          equal('C1.all-three-old-findings', ['101:a-rotated', '102:b-live', '103:c-saved'], rec.oldFindings.map(f => f.id));
        }

        const runJudge = async (state: string, name: string, opts: { cellId?: string; measuredMain?: string; extraLanding?: number; securityFile?: boolean } = {}) => {
          const cellId = opts.cellId ?? 'CELL';
          const rows: CellIn[] = (JSON.parse(readFileSync(join(state, 'rows.json'), 'utf8')) as ChecklistItem[])
            .filter(r => r.id === cellId)
            .map(row => judgeCellInput(row));
          const cells = new Map(rows.map(row => [row.id, row]));
          const activeLandings = opts.extraLanding ? [...landings, { pr: opts.extraLanding, head: main, landing: main }] : landings;
          const facts = new Map<number, PrFacts>(
            activeLandings.map(({ pr, head }): [number, PrFacts] => [
              pr,
              {
                pr,
                merged: true,
                landedHead: head,
                files: opts.securityFile && pr === 101 ? [fileFor(pr), 'src/auth/login.ts'] : [fileFor(pr)],
                securityFindings: [],
                binding: { declared: [cellId], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
                // PR 102 and 103 still have open findings on their own; only the cell review can clear the cell.
                reviewCoreClear: pr === 101,
                securityClear: !opts.securityFile,
                receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [fileFor(pr)], grade: 'L2' },
              },
            ]),
          );
          const summaries: SimSummaryIn[] = activeLandings.flatMap(({ pr, head }) =>
            [1, 2, 3, 4, 5].map((seed): SimSummaryIn => ({
              runId: `${pr}-${head.slice(0, 12)}-s${seed}-SETTLED-FORMULA-ONE`,
              summary: {
                scenarios: (['legacy', 'graph'] as const).map(engine => ({
                  world: 'supervisors',
                  scenario: 'SETTLED-FORMULA-ONE',
                  engine,
                  seed,
                  expected: 'green',
                  actual: 'pass',
                  verdict: 'pass',
                  diffFirstLine: null,
                  observedReason: null,
                  dir: 'd',
                  wallMs: 1,
                })),
              },
            })),
          );
          const ports: ButlerPorts = {
            memory: fileMemory(join(state, `memory-${name}`)),
            merged: new Set(facts.keys()),
            freshFacts: () => facts,
            readCell: id => cells.get(id) ?? null,
            sign: (id, evidence, _expected, _attribution, commitSign) => {
              commitSign(() => {
                cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' });
              });
            },
            expireHolds: () => [],
            post: () => null,
            answerHand: () => null,
            escalateHand: () => null,
            simSourceAt: (_head, path) => {
              try {
                return readFileSync(join(source, path), 'utf8');
              } catch {
                return null;
              }
            },
            simSummaries: () => summaries,
            doorHoldMs: 0,
            judgeCriterion: async input =>
              input.sceneReview
                ? {
                    ...(await quotingReader(input)),
                    requirements: input.requirements.map(q => ({
                      id: q.id,
                      classification: 'must' as const,
                      fulfilled: true,
                      evidenceIds: ['SCENE'],
                      reason: [...sceneCheckLines(input.evidence[0]!.text, '', '', 0, () => null)][0] ?? '',
                    })),
                  }
                : {
                    trusted: true,
                    policyVersion: 'sim',
                    requirements: input.requirements.map(q => ({
                      id: q.id,
                      classification: 'must' as const,
                      fulfilled: true,
                      evidenceIds: [input.evidence[0]!.id],
                      reason: 'seeded',
                    })),
                  },
            cellReviewContext: { stateRoot: state, repo, main: opts.measuredMain ?? main },
          };
          const result = await runTick({ now: new Date(), version: '9.9.9', cells: rows, prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
          const why = [...result.signRefused, ...result.notSigned].filter(r => r.cell === cellId).map(r => r.why).join(' ');
          ctx.recorder.event('cell-reviewed-once-on-main.tick', { name, cellId, signed: result.signed, why });
          return { signed: result.signed.includes(cellId), why };
        };

        // C1: judge signs when one cell review clears all 3 landings
        const clear = await runJudge(goodCmd.state, 'clear');
        equal(`C1.judge-signs-cell (${clear.why})`, true, clear.signed);

        // E1.1: a finding still there leaves the cell unsigned
        const stillCmd = runReviewCommand(
          'still-there',
          'CELL',
          `VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none\n${rowOk}\nOLD 1: still there\nOLD 2: gone ${fileFor(102)}:1\nOLD 3: gone ${fileFor(103)}:1`,
        );
        const stillJudge = await runJudge(stillCmd.state, 'still-there');
        equal('E1.still-there.unsigned', false, stillJudge.signed);
        equal('E1.still-there.reason', true, stillJudge.why.includes('old finding'));

        // E1.2: a new core finding leaves the cell unsigned
        const newCoreCmd = runReviewCommand(
          'new-core',
          'CELL',
          `VERDICT: FAIL\nMUST-FIX:\n- [core] ordinary102 returns wrong value\nSHOULD-FIX: none\n${rowOk}\n${oldGone}`,
        );
        const newCoreJudge = await runJudge(newCoreCmd.state, 'new-core');
        equal('E1.new-core.unsigned', false, newCoreJudge.signed);
        equal('E1.new-core.reason', true, newCoreJudge.why.includes('new core finding'));

        // E1.3: an unanswered finding (omitted OLD 3) is refused by command and leaves cell unsigned in judge
        const unansweredCmd = runReviewCommand(
          'unanswered',
          'CELL',
          `VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none\n${rowOk}\nOLD 1: gone ${fileFor(101)}:1\nOLD 2: gone ${fileFor(102)}:1`,
          1,
        );
        equal('E1.unanswered.no-saved-record', [], unansweredCmd.files);
        const unansweredState = join(root, 'unanswered-record');
        cpSync(goodCmd.state, unansweredState, { recursive: true });
        const savedPath = join(unansweredState, 'review-results', `cell-CELL-${main.slice(0, 12)}.json`);
        const savedRecord = JSON.parse(readFileSync(savedPath, 'utf8')) as CellReviewRecord;
        writeFileSync(savedPath, JSON.stringify({ ...savedRecord, oldFindings: savedRecord.oldFindings.slice(0, 2) }));
        const unansweredJudge = await runJudge(unansweredState, 'unanswered-record');
        equal('E1.unanswered.unsigned', false, unansweredJudge.signed);
        equal('E1.unanswered.reason', true, unansweredJudge.why.includes('old findings differ'));

        // E1.4: a landing not in the list leaves the cell unsigned
        const missingLandingState = join(root, 'missing-landing');
        cpSync(goodCmd.state, missingLandingState, { recursive: true });
        const missingPath = join(missingLandingState, 'review-results', `cell-CELL-${main.slice(0, 12)}.json`);
        writeFileSync(missingPath, JSON.stringify({ ...savedRecord, landings: savedRecord.landings.slice(0, 2) }));
        const missingLandingJudge = await runJudge(missingLandingState, 'missing-landing');
        equal('E1.landing-not-in-list.unsigned', false, missingLandingJudge.signed);
        equal('E1.landing-not-in-list.reason', true, missingLandingJudge.why.includes('landed pull requests differ'));

        // E1.5a: changed rows leave the cell unsigned
        const changedRowsState = join(root, 'changed-rows');
        cpSync(goodCmd.state, changedRowsState, { recursive: true });
        board(changedRowsState, true);
        const changedRowsJudge = await runJudge(changedRowsState, 'changed-rows');
        equal('E1.changed-rows.unsigned', false, changedRowsJudge.signed);
        equal('E1.changed-rows.reason', true, changedRowsJudge.why.includes('completion rows changed'));

        // E1.5b: changed code leaves the cell unsigned
        put(fileFor(101), 'export function ordinary101() { return false; }\n');
        const changedMain = commit('reviewed code changed');
        const changedCodeJudge = await runJudge(goodCmd.state, 'changed-code', { measuredMain: changedMain });
        equal('E1.changed-code.unsigned', false, changedCodeJudge.signed);
        equal('E1.changed-code.reason', true, changedCodeJudge.why.includes('reviewed code changed'));

        // E1.6: security work is refused by the command and left unsigned by the judge
        const secCmd = runReviewCommand('security', 'SEC_CELL', `VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none\n${rowOk}\n${oldGone}`, 1);
        equal('E1.security.no-saved-record', [], secCmd.files);
        const secState = join(root, 'security-judge');
        cpSync(goodCmd.state, secState, { recursive: true });
        const secJudge = await runJudge(secState, 'security-judge', { cellId: 'SEC_CELL', securityFile: true });
        equal('E1.security.unsigned', false, secJudge.signed);

        ctx.recorder.event('cell-reviewed-once-on-main.done', { main, landingsCount: landings.length, failures });
        return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
