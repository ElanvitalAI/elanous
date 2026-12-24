import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import type { GoalContract } from '../goal-contract/index.js';
import type { StageRow } from '../stage-ledger/index.js';
import { cellReviewHistory, judgeCellReview, measureCellReviewInput, type CellReviewRow } from './contract-review.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const proof = { kind: 'sim', ref: 'judge/CELL-REVIEW-COMMAND-TO-JUDGE', status: 'new' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
  core: [{ id: 'C1', claim: 'An ordinary call returns true', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A changed input', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Run the command and judge', proof }] };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cell-measure-')); roots.push(root);
  const repo = join(root, 'repo'); mkdirSync(repo);
  const git = gitAt(repo);
  const run = (...args: string[]) => { const r = git([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
  run('init', '-qb', 'main'); writeFileSync(join(repo, 'base.txt'), 'base'); run('add', '.'); run('commit', '-qm', 'base');
  const oldHead = run('rev-parse', 'HEAD');
  run('checkout', '-qb', 'pr'); writeFileSync(join(repo, 'code.ts'), 'export const ordinary = () => true;\n'); run('add', '.'); run('commit', '-qm', 'PR head');
  const head = run('rev-parse', 'HEAD'); run('checkout', '-q', 'main'); run('merge', '--squash', 'pr'); run('commit', '-qm', 'squash (#101)');
  const main = run('rev-parse', 'HEAD'); run('update-ref', 'refs/remotes/origin/main', main);
  mkdirSync(join(root, 'stage-ledger')); mkdirSync(join(root, 'review-results')); mkdirSync(join(root, 'land-graph'));
  writeFileSync(join(root, 'land-graph/ledger.jsonl'), JSON.stringify({ event: 'landed', pr: 101, head }) + '\n');
  const row: CellReviewRow = { contract, evidence: '#101', doneCriterion: 'An ordinary call returns true' };
  const measure = (r = row) => measureCellReviewInput('CELL', main, repo, root, { row: r, history: cellReviewHistory(repo, main) });
  const ledger = (generation: string, head: string, at: string, findings: unknown[], must: string[] = []) => {
    const row: StageRow = { stage: 'review', id: `${head}-${at}`, subject: `101@${head}`, phase: 'result', actor: 'TEST', reason: 'review', path: 'other', at,
      meta: { state: 'result', reviewed: true, verdict: 'pass', findings, must } };
    appendFileSync(join(root, `stage-ledger/review.jsonl${generation}`), JSON.stringify(row) + '\n');
  };
  const save = (name: string, data: Record<string, unknown>) => writeFileSync(join(root, 'review-results', `${name}.json`), JSON.stringify({ pr: 101, reviewed: true, ...data }));
  return { root, repo, git, run, oldHead, head, main, row, measure, ledger, save };
}

test('rows measure core, edges, universe and doneCriterion; squash commits replace unlanded PR heads', () => {
  const f = fixture(), original = f.measure();
  expect(f.git(['merge-base', '--is-ancestor', f.head, f.main]).status).toBe(1);
  expect(original.landings).toEqual([{ pr: 101, landing: f.main }]);
  for (const changed of [
    { ...f.row, doneCriterion: 'A changed completion criterion' },
    { ...f.row, contract: { ...contract, core: [{ ...contract.core[0]!, claim: 'Changed core' }] } },
    { ...f.row, contract: { ...contract, edges: [{ ...contract.edges[0]!, case: 'Changed edge' }] } },
    { ...f.row, contract: { ...contract, universe: [{ ...contract.universe![0]!, event: 'Changed event' }] } },
  ]) expect(f.measure(changed).rowsHash).not.toBe(original.rowsHash);
  expect(f.measure({ ...f.row, contract: { ...contract, sim: { device: 'judge', status: 'new' } } }).rowsHash).toBe(original.rowsHash);
  expect(() => f.measure({ ...f.row, evidence: '#999' })).toThrow('PR 999 has no landing on measured main');
});

test('one bounded lazy history snapshot serves every cell and caches failure', () => {
  const f = fixture(); const calls: { args: readonly string[]; timeout?: number }[] = [];
  const git: GitRun = (args, opts) => { calls.push({ args, timeout: opts?.timeoutMs }); return f.git(args, opts); };
  const history = cellReviewHistory(f.repo, f.main, git);
  expect(calls).toEqual([]);
  const first = history(); expect(history()).toBe(first);
  expect(calls.map(c => [c.args[0], c.timeout])).toEqual([['rev-parse', 10_000], ['log', 10_000]]);
  let reads = 0;
  const unavailable = cellReviewHistory(f.repo, f.main, () => { reads++; return { status: null, stdout: '', stderr: 'timeout', timedOut: true }; });
  expect(() => unavailable()).toThrow('timeout'); expect(() => unavailable()).toThrow('timeout'); expect(reads).toBe(1);
});

test('no saved cell review performs no history read or git call', () => {
  const f = fixture(); let reads = 0;
  const result = judgeCellReview({ cell: 'CELL', row: f.row, stateRoot: f.root, repo: '/missing-repo', main: f.main,
    history: () => { reads++; throw Error('must not read'); } });
  expect(result).toBeNull(); expect(reads).toBe(0);
});

test('live, both rotations, saved findings and must rows merge by id or text in deterministic order', () => {
  const f = fixture();
  f.ledger('.2', f.oldHead, '2026-12-24T00:00:00Z', [{ class: 'core', text: 'duplicated' }]);
  f.ledger('.1', f.head, '2026-12-24T01:00:00Z', [{ id: 'z', class: 'core', text: 'rotation one' }]);
  f.ledger('', f.head, '2026-12-24T02:00:00Z', [{ id: 'b', class: 'core', text: 'live' }], ['legacy must']);
  f.save('pr-101-copy', { headCommit: f.oldHead, at: '2026-12-24T00:00:00Z', findings: [{ id: 'a', class: 'core', text: 'duplicated' }, { id: 'edge', class: 'edge', text: 'ignore' }] });
  const actual = f.measure().oldFindings;
  expect(actual.map(f => f.text)).toEqual(['legacy must', 'duplicated', 'live', 'rotation one']);
  expect(actual.filter(f => f.text === 'duplicated')).toEqual([{ id: '101:a', text: 'duplicated' }]);
  expect(f.measure().oldFindings).toEqual(actual);
});

test('only a later fixed answer at the landed head closes a finding, across all stores; reopening and undated opens stay', () => {
  const f = fixture();
  f.ledger('.1', f.oldHead, '2026-12-24T01:00:00Z', [{ id: 'old', class: 'core', text: 'old finding' }]);
  const fixed = [{ id: 'old', class: 'core', text: 'old finding', fixed: true }];
  f.save('pr-101-fixed', { headCommit: f.oldHead, at: '2026-12-24T02:00:00Z', findings: fixed });
  expect(f.measure().oldFindings).toEqual([{ id: '101:old', text: 'old finding' }]);
  f.save('pr-101-fixed', { headCommit: f.head, at: '2026-12-24T00:00:00Z', findings: fixed });
  expect(f.measure().oldFindings).toHaveLength(1);
  f.save('pr-101-fixed', { headCommit: f.head, reviewedAt: Date.parse('2026-12-24T02:00:00Z'), findings: fixed });
  expect(f.measure().oldFindings).toEqual([]);
  f.ledger('', f.head, '2026-12-24T03:00:00Z', [{ id: 'old', class: 'core', text: 'old finding' }]);
  expect(f.measure().oldFindings).toHaveLength(1);
  f.ledger('', f.head, '2026-12-24T04:00:00Z', fixed);
  expect(f.measure().oldFindings).toEqual([]);
  f.save('pr-101-undated', { findings: [{ id: 'old', class: 'core', text: 'old finding' }] });
  expect(f.measure().oldFindings).toHaveLength(1);
});


test('starting another review does not erase a core finding the stage projection still carries', () => {
  const f = fixture();
  f.ledger('', f.head, '2026-12-24T01:00:00Z', [{ id: 'open', class: 'core', text: 'prior open finding' }]);
  const running: StageRow = { stage: 'review', id: 'running', subject: `101@${f.head}`, phase: 'exec', actor: 'TEST', reason: 'retry', path: 'other',
    at: '2026-12-24T02:00:00Z', meta: { state: 'running' } };
  appendFileSync(join(f.root, 'stage-ledger/review.jsonl'), JSON.stringify(running) + '\n');
  expect(f.measure().oldFindings).toEqual([{ id: '101:open', text: 'prior open finding' }]);
});
