import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { measureCellCode } from '../../../agent-substrate/cell-review-code.js';
import type { CellReviewRecord } from '../../../agent-substrate/cell-review-record.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'CELL-REVIEW-READ-BY-JUDGE';
const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The result is bound to the head', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A different head', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Load the review ledger', proof }] };
const rowsHash = (c: GoalContract) => createHash('sha256').update(JSON.stringify({ core: c.core, edges: c.edges, universe: c.universe, doneCriterion: null })).digest('hex');

export const simWorldScenarios: SimWorldScenario[] = [{ id: ID, title: 'The judge reads a fresh cell review for all its landed PRs', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'cell-review-')), repo = join(root, 'repo'), state = join(root, 'state');
  mkdirSync(repo, { recursive: true }); mkdirSync(join(state, 'review-results'), { recursive: true });
  const git = gitAt(repo);
  const run = (...args: string[]) => { const r = git([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  run('init', '-q'); writeFileSync(join(repo, 'base.txt'), 'base\n'); run('add', '.'); run('commit', '-qm', 'base');
  const landings = [101, 102, 103].map(pr => { writeFileSync(join(repo, `code-${pr}.txt`), `reviewed ${pr}\n`); run('add', '.'); run('commit', '-qm', `landing (#${pr})`); return { pr, landing: run('rev-parse', 'HEAD') }; });
  const main = run('rev-parse', 'HEAD');
  const original: CellReviewRecord = { cell: ID, mainCommit: main, landings, rowsHash: rowsHash(contract), codeHash: measureCellCode(repo, main, landings).hash,
    reviewer: 'independent', reviewed: true, verdict: 'pass', oldFindings: [], newCoreFindings: [], rowAnswers: ['C1', 'E1', 'U1'].map(id => ({ id, status: 'kept' as const, file: 'code-101.txt', line: 1 })) };
  const failures: string[] = [];
  const assert = (part: string, label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const judge = async (name: string, record: CellReviewRecord, opts: { changedRows?: boolean; security?: boolean; securityReviewed?: boolean; sensitiveTitle?: string; oldClear?: boolean } = {}) => {
    writeFileSync(join(state, 'review-results', `cell-${ID}-${main.slice(0, 12)}.json`), JSON.stringify(record));
    const c: GoalContract = opts.sensitiveTitle === 'customer' ? { ...contract, core: [{ ...contract.core[0]!, claim: 'The customer output is readable' }] } : opts.changedRows ? { ...contract, core: [{ ...contract.core[0]!, claim: 'Changed completion row' }] } : contract;
    let cell: CellIn = { id: ID, title: opts.sensitiveTitle ?? ID, status: 'yellow', contract: c, evidence: `${landings.map(l => `#${l.pr}`).join('\n')}\nE4 test 층 — runId ${ID} · 칸 ${ID} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` };
    const file = 'src/kit/requirement-judge/contract-evidence.ts';
    const summaries = landings.flatMap(({ pr, landing }) => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${landing.slice(0, 12)}-s${seed}-SETTLED-FORMULA-ONE`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: 'SETTLED-FORMULA-ONE', engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));
    const facts = new Map<number, PrFacts>(landings.map(({ pr, landing }) => [pr, { pr, merged: true, landedHead: landing, files: opts.security ? [file, 'src/auth/login.ts'] : [file], securityFindings: [],
      binding: { declared: [ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: opts.oldClear === true, securityClear: true, ...(opts.securityReviewed ? { terraVerdict: 'pass' } : {}),
      receipt: { head: landing, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]));
    const ports = { memory: fileMemory(join(state, name)), merged: new Set(facts.keys()), freshFacts: () => facts, readCell: () => cell,
      sign: (_id: string, evidence: string, _expected: unknown, _attribution: unknown, commit: (write: () => void) => void) => { commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }); }, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      simSourceAt: (_head: string, path: string) => { try { return readFileSync(join(process.cwd(), path), 'utf8'); } catch { return null; } }, simSummaries: () => summaries, doorHoldMs: 0,
      judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => {
        const said = await quotingReader(input);
        if (!said.trusted) return said;
        const line = [...sceneCheckLines(input.evidence[0]!.text, 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts', '', 0, () => null)][0]!;
        return { ...said, requirements: said.requirements.map(r => ({ ...r, reason: line })) };
      },
      cellReviewContext: { stateRoot: state, repo, main: run('rev-parse', 'HEAD') } } as unknown as ButlerPorts;
    const result = await runTick({ now: new Date('2026-12-24T05:19:00Z'), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
    return { signed: result.signed.includes(ID), why: [...result.signRefused.map(r => r.why), ...result.notSigned.map(r => r.why)].join(' '), details: result };
  };
  const clear = await judge('clear', original);
  assert('C1', `three landed PRs signed with one clear record (${clear.why || JSON.stringify(clear.details)})`, true, clear.signed);
  assert('U1', 'shipped judge signs in the test universe', true, clear.signed);
  const still = await judge('still', { ...original, oldFindings: [{ id: 'old', answer: { number: 1, status: 'still there' } }] }, { oldClear: true });
  assert('E1', 'still there stays unsigned', false, still.signed); assert('E1', 'still there is named', true, still.why.includes('old finding'));
  const newFinding = await judge('new', { ...original, newCoreFindings: ['new bug'] });
  assert('E1', 'new core finding stays unsigned', false, newFinding.signed); assert('E1', 'new core finding is named', true, newFinding.why.includes('new core finding'));
  const missing = await judge('missing', { ...original, landings: landings.slice(0, 2) });
  assert('E1', 'missing landing stays unsigned', false, missing.signed); assert('E1', 'missing landing is named', true, missing.why.includes('landed pull requests differ'));
  const rows = await judge('rows', original, { changedRows: true });
  assert('E1', 'changed rows stay unsigned', false, rows.signed); assert('E1', 'changed rows are named', true, rows.why.includes('completion rows changed'));
  const security = await judge('security', original, { security: true });
  assert('E1', 'security work cannot use the cell record', false, security.signed); assert('E1', 'security work is named', true, security.why.includes('security'));
  const securityReviewed = await judge('security-reviewed', { ...original, newCoreFindings: ['new bug'] }, { security: true, securityReviewed: true, oldClear: true });
  assert('E1', 'security-reviewed work ignores a failed cell record', true, securityReviewed.signed);
  for (const title of ['money', 'deletion', 'customer']) {
    const sensitive = await judge(title, { ...original, newCoreFindings: ['new bug'] }, { sensitiveTitle: title, oldClear: true });
    // The failed record is not what stops it (it would say «new core finding»): such a cell waits for a held proof and DIRECTOR's reading.
    assert('E1', `${title} work ignores a failed cell record`, true, !sensitive.signed && sensitive.why.includes('is signed only by a held scene proof') && !sensitive.why.includes('new core finding'));
  }
  const failedOverClear = await judge('old-clear', { ...original, newCoreFindings: ['new bug'] }, { oldClear: true });
  assert('E1', 'new core finding overrides old clear reviews', false, failedOverClear.signed); assert('E1', 'overriding finding is named', true, failedOverClear.why.includes('new core finding'));
  writeFileSync(join(repo, 'elsewhere.txt'), 'outside\n'); run('add', '.'); run('commit', '-qm', 'unrelated');
  const elsewhere = await judge('elsewhere', original); assert('C1', 'unrelated change stays clear', true, elsewhere.signed);
  writeFileSync(join(repo, 'code-101.txt'), 'changed\n'); run('add', '.'); run('commit', '-qm', 'reviewed change');
  const changed = await judge('changed', original); assert('E1', 'reviewed code change stays unsigned', false, changed.signed); assert('E1', 'reviewed code change is named', true, changed.why.includes('reviewed code changed'));
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
} }];
