import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { measureCellCode } from '../../../agent-substrate/cell-review-code.js';
import type { CellReviewRecord } from '../../../agent-substrate/cell-review-record.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'CELL-REVIEW-READ-BY-JUDGE-FAULTS';
const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The landed result is reviewed', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Another cell can sign independently', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'A judge tick reads saved cell reviews', proof }] };
// Each cell has its own completion rows, as required by the judge's copied-row gate.
const cellRows: Record<string, readonly [string, string, string]> = {
  A: ['The short-name cell keeps its own blocking review', 'A newer longer-name review is present', 'Read the short-name blocking record'],
  'A-B': ['The longer-name cell can use its clear review', 'A blocking shorter-name neighbor is present', 'Read the longer-name passing record'],
  FAILED: ['A fail verdict alone prevents signing', 'The failure has no finding rows', 'Read the fail-only verdict beside other records'],
  UNREADABLE: ['A corrupted review defers its cell', 'Parsing fails despite clear PR reviews', 'Retry a corrupted record on a later tick'],
  HEALTHY: ['A cell without a saved review uses the clean PR review', 'Neighbors have review faults', 'Sign a healthy cell while its neighbors wait'],
};
function contractFor(cell: string): GoalContract {
  const rows = cellRows[cell];
  if (!rows) throw new Error(`missing fixture contract for ${cell}`);
  return { ...contract, core: [{ ...contract.core[0]!, claim: rows[0] }], edges: [{ ...contract.edges[0]!, case: rows[1] }],
    universe: [{ ...contract.universe![0]!, event: rows[2] }] };
}
const rowsHash = (c: GoalContract) => createHash('sha256').update(JSON.stringify({ core: c.core, edges: c.edges, universe: c.universe, doneCriterion: null })).digest('hex');

export const simWorldScenarios: SimWorldScenario[] = [{ id: ID, title: 'Stored review faults cannot turn clean PR reviews into false signatures', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'cell-review-faults-'));
  const repo = join(root, 'repo'), stateRoot = join(root, 'state'), records = join(stateRoot, 'review-results');
  mkdirSync(repo, { recursive: true }); mkdirSync(records, { recursive: true });
  const git = gitAt(repo, { timeoutMs: 10_000 });
  const run = (...args: string[]) => {
    const result = git([...SMART_MERGE_IDENTITY, ...args]);
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  run('init', '-q'); writeFileSync(join(repo, 'code.txt'), 'reviewed source\n');
  run('add', '.'); run('commit', '-qm', 'landing (#101)');
  const main = run('rev-parse', 'HEAD'), landings = [{ pr: 101, landing: main }];
  const original: CellReviewRecord = { cell: 'A', mainCommit: main, landings,
    rowsHash: rowsHash(contractFor('A')),
    codeHash: measureCellCode(repo, main, landings).hash, reviewer: 'independent', reviewed: true,
    verdict: 'pass', oldFindings: [], newCoreFindings: [], rowAnswers: ['C1', 'E1', 'U1'].map(id => ({id, status:'kept' as const, file:'code.txt', line:1})) };
  const failures: string[] = [];
  const assert = (point: string, label: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${point}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const save = (record: CellReviewRecord) => {
    const path = join(records, `cell-${record.cell}-${record.mainCommit.slice(0, 12)}.json`);
    writeFileSync(path, JSON.stringify({ ...record, rowsHash: rowsHash(contractFor(record.cell)) })); return path;
  };
  const judge = (name: string, ids: readonly string[], measuredMain = main) => {
    const cells = new Map<string, CellIn>(ids.map(id => [id, { id, title: id, status: 'yellow', contract: contractFor(id),
      evidence: `#101\nE4 test 층 — runId ${ID} · 칸 ${id} · 명령: bun test ./src/agent-substrate/cell-review-record.test.ts · rc 0` }]));
    const file = 'src/kit/requirement-judge/contract-evidence.ts';
    const facts = new Map<number, PrFacts>([[101, { pr: 101, merged: true, landedHead: main, files: [file], securityFindings: [],
      binding: { declared: [...ids], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      reviewCoreClear: true, securityClear: true,
      receipt: { head: main, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } }]]);
    const summaries: SimSummaryIn[] = [1, 2, 3, 4, 5].map(seed => ({ runId: `101-${main.slice(0, 12)}-s${seed}-SETTLED-FORMULA-ONE`,
      summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: 'SETTLED-FORMULA-ONE', engine, seed,
        expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
    const ports: ButlerPorts = {
      memory: fileMemory(join(root, name)), merged: new Set([101]), freshFacts: () => facts, readCell: id => cells.get(id) ?? null,
      sign: (id, evidence, _expected, _attribution, commit) => {
        commit(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }); });
      },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      judgeCriterion: quotingReader,
      simSourceAt: (_head, path) => { try { return readFileSync(join(process.cwd(), path), 'utf8'); } catch { return null; } },
      simSummaries: () => summaries, doorHoldMs: 60 * 60_000, cellReviewContext: { stateRoot, repo, main: measuredMain },
    };
    return async (tick = 0) => runTick({ now: new Date(Date.parse('2026-12-24T05:19:00Z') + tick * 60_000), version: '9.9.9',
      cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
  };
  save({ ...original, verdict: 'fail' });
  const failOnly = await judge('fail-only', ['A'])();
  assert('1', 'fail without findings stays unsigned on clean PR reviews', false, failOnly.signed.includes('A'));
  assert('1', 'the fail verdict is explained', true, failOnly.signRefused.some(r => r.cell === 'A' && r.why.includes('review verdict not clear')));
  save({ ...original, newCoreFindings: ['saved core defect'] });
  const brokenMain = 'f'.repeat(40);
  const throwsAfterBlock = await judge('measurement-throws', ['A'], brokenMain)();
  assert('2a', 'known block survives a freshness exception', false, throwsAfterBlock.signed.includes('A'));
  assert('2a', 'freshness exception is explained', true, throwsAfterBlock.signRefused.some(r => r.cell === 'A' && r.why.includes('git rev-parse failed')));
  const unreadablePath = save(original);
  writeFileSync(unreadablePath, '{broken JSON');
  const retry = judge('unreadable', ['A', 'HEALTHY']);
  const unreadable = await retry();
  assert('2b', 'unreadable record stays unsigned', false, unreadable.signed.includes('A'));
  assert('2b', 'unreadable cell has a readable retry reason', true, unreadable.signRefused.some(r => r.cell === 'A' && r.why.includes('cell review unmeasured') && r.why.includes('retry next tick')));
  assert('E1', 'healthy cell signs beside an unreadable record', true, unreadable.signed.includes('HEALTHY'));
  save(original);
  const recovered = await retry(1);
  assert('2b', 'repaired record is read again on the very next tick', true, recovered.signed.includes('A'));
  assert('2b', 'transient refusal was not carried', false, recovered.signRefused.some(r => r.cell === 'A' && r.carriedMin !== undefined));
  // A directory at the selected record path deterministically fails readFileSync
  // even for a privileged test process; chmod would not test that reliably.
  rmSync(unreadablePath); mkdirSync(unreadablePath);
  const readFailure = await judge('read-fails', ['A', 'HEALTHY'])();
  assert('2b', 'filesystem read failure stays unsigned', false, readFailure.signed.includes('A'));
  assert('2b', 'filesystem read failure is explained', true, readFailure.signRefused.some(r => r.cell === 'A' && r.why.includes('cell review unmeasured')));
  assert('E1', 'healthy cell signs beside a filesystem read failure', true, readFailure.signed.includes('HEALTHY'));
  rmSync(unreadablePath, { recursive: true }); save(original);
  const unmeasured = await judge('clean-measurement-throws', ['A', 'HEALTHY'], brokenMain)();
  assert('2b', 'failed freshness read of a clean record stays unsigned', false, unmeasured.signed.includes('A'));
  assert('2b', 'failed freshness read is retried', true, unmeasured.signRefused.some(r => r.cell === 'A' && r.why.includes('git rev-parse failed') && r.why.includes('retry next tick')));
  assert('E1', 'healthy cell signs beside a failed freshness read', true, unmeasured.signed.includes('HEALTHY'));
  const shortName = save({ ...original, newCoreFindings: ['cell A remains blocked'] });
  const longName = save({ ...original, cell: 'A-B' });
  utimesSync(shortName, 1, 1); utimesSync(longName, 2, 2);
  const exactName = await judge('exact-name', ['A', 'A-B', 'HEALTHY'])();
  assert('3', 'newer A-B record never hides the block of A', false, exactName.signed.includes('A'));
  assert('3', 'A reports its own core finding', true, exactName.signRefused.some(r => r.cell === 'A' && r.why.includes('new core finding')));
  assert('3', 'clean A-B signs independently of the block of A', true, exactName.signed.includes('A-B'));
  assert('E1', 'healthy cell signs beside the exact-name block in the same tick', true, exactName.signed.includes('HEALTHY'));
  save({ ...original, cell: 'FAILED', verdict: 'fail' });
  const mixedUnreadable = save({ ...original, cell: 'UNREADABLE' });
  writeFileSync(mixedUnreadable, '{broken JSON');
  const mixed = await judge('mixed-faults', ['A', 'A-B', 'FAILED', 'UNREADABLE', 'HEALTHY'])();
  assert('U1', `one tick signs exactly the two healthy cells among mixed record faults (${JSON.stringify({ refused: mixed.signRefused, notSigned: mixed.notSigned })})`, ['A-B', 'HEALTHY'], [...mixed.signed].sort());
  assert('U1', 'mixed tick names the blocked cell', true, mixed.signRefused.some(r => r.cell === 'A' && r.why.includes('new core finding')));
  assert('U1', 'mixed tick names the fail-only verdict', true, mixed.signRefused.some(r => r.cell === 'FAILED' && r.why.includes('review verdict not clear')));
  assert('U1', 'mixed tick defers only the unreadable cell for retry', true, mixed.signRefused.some(r => r.cell === 'UNREADABLE' && r.why.includes('retry next tick')));
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
} }];
