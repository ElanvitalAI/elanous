// STAGE-LEDGER-1TO1 — kit/stage-ledger/lint «단계 ↔ 원장 ↔ 주인 1:1:1». Expectations are literals (rule 11): finding codes, messages and
// summary rows are written out, never rebuilt from the lint's own helpers. The last test lints the REAL repo files.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { LIAISON_MAP_PATH, parseLiaisonMap } from '../liaison/index.js';
import { liaisonStageFacts, lintStageLedgers, readStageLedgerLintInput, stageLedgerSummary, type LiaisonStageFacts, type StagePolicyFile } from './lint.js';

const liaison: ReadonlyMap<string, LiaisonStageFacts> = new Map([
  ['배정', { A: ['DSP'], ledgers: ['stage-ledger/assign'] }],
  ['리뷰', { A: ['REVIEW-LOOP'], ledgers: ['stage-ledger/review'] }],
]);
const chain = (...stages: [string, string][]): StagePolicyFile => ({ file: 'chain.yaml', doc: { version: 1, stages: stages.map(([id, l]) => ({ id, liaison: l })) } });
const assignDoc = (over: Record<string, unknown> = {}) => ({ version: 1, stage: 'assign', owner: 'DSP', door: 'DSP',
  paths: [{ id: 'dsp', match: { actors: ['DSP'] } }, { id: 'op-force', match: { force: true } }, { id: 'self-claim', match: { self: true } }, { id: 'other' }], ...over });
const reviewDoc = (over: Record<string, unknown> = {}) => ({ version: 1, stage: 'review', owner: 'REVIEW-LOOP', door: 'REVIEW-LOOP',
  paths: [{ id: 'review-loop', match: { via: 'review-loop' } }, { id: 'other' }], ...over });

test('a stage YAML that agrees with the liaison map: no finding · one row (ledger · one door · side paths = paths − the door own)', () => {
  const r = lintStageLedgers({ chain: chain(['assign', '배정']), policies: [{ file: 'assign.yaml', doc: assignDoc() }], liaison });
  expect(r.findings as unknown).toEqual([]);
  expect(r.rows as unknown).toEqual([{ stage: 'assign', liaison: '배정', owner: 'DSP', declared: true, ledger: 'stage-ledger/assign.jsonl', doors: 1, paths: ['dsp', 'op-force', 'self-claim'], sidePaths: 2 }]);
  expect(stageLedgerSummary(r.rows)).toBe('단계 원장 1:1:1 1/1 — 배정 DSP stage-ledger/assign.jsonl 문 1 · 옆문 2');
});

test('owner ≠ the liaison map A is an error', () => {
  const r = lintStageLedgers({ chain: chain(['assign', '배정']), policies: [{ file: 'assign.yaml', doc: assignDoc({ owner: 'OP', door: 'OP' }) }], liaison });
  expect(r.findings as unknown).toEqual([{ level: 'error', code: 'stage-ledger-owner', message: 'assign.yaml: owner OP ≠ liaison-map 배정 A DSP — one stage · one owner' }]);
});

test('two YAMLs on one ledger path, or on one stage id, are errors', () => {
  const ledger = lintStageLedgers({ chain: chain(['assign', '배정'], ['review', '리뷰']), liaison, policies: [
    { file: 'assign.yaml', doc: assignDoc() }, { file: 'review.yaml', doc: reviewDoc({ ledger: 'stage-ledger/assign.jsonl' }) }] });
  expect(ledger.findings.filter(f => f.level === 'error') as unknown).toEqual([{ level: 'error', code: 'stage-ledger-duplicate', message: 'review.yaml: ledger stage-ledger/assign.jsonl is also the assign stage\'s — one ledger per stage' }]);
  const stage = lintStageLedgers({ chain: chain(['assign', '배정']), liaison, policies: [
    { file: 'assign.yaml', doc: assignDoc() }, { file: 'assign-copy.yaml', doc: assignDoc() }] });
  expect(stage.findings as unknown).toEqual([
    { level: 'error', code: 'stage-ledger-policy', message: 'assign-copy.yaml: stage: must be assign-copy' },
    { level: 'error', code: 'stage-ledger-duplicate', message: 'assign-copy.yaml: stage assign is also declared by assign.yaml — one stage · one ledger' },
  ]);
});

test('a door that is a list or empty is an error (one stage · one door) · the row counts no door', () => {
  const multi = lintStageLedgers({ chain: chain(['assign', '배정']), policies: [{ file: 'assign.yaml', doc: assignDoc({ door: ['DSP', 'OP'] }) }], liaison });
  expect(multi.findings as unknown).toEqual([{ level: 'error', code: 'stage-ledger-door', message: 'assign.yaml: door must be one seat/door address (got ["DSP","OP"]) — one stage · one door' }]);
  expect(multi.rows.map(x => x.doors) as unknown).toEqual([0]);
  const empty = lintStageLedgers({ chain: chain(['assign', '배정']), policies: [{ file: 'assign.yaml', doc: assignDoc({ door: '' }) }], liaison });
  expect(empty.findings.map(f => f.code) as unknown).toEqual(['stage-ledger-door']);
});

test('a chain stage with no YAML is a warning (원장 미선언), not an error · the summary lists it', () => {
  const r = lintStageLedgers({ chain: chain(['assign', '배정'], ['review', '리뷰']), policies: [{ file: 'assign.yaml', doc: assignDoc() }], liaison });
  expect(r.findings as unknown).toEqual([{ level: 'warning', code: 'stage-ledger-missing', message: '리뷰(review): 원장 미선언 — no graphs/policies/stage-ledger/review.yaml yet (owner by liaison map: REVIEW-LOOP)' }]);
  expect(r.rows[1] as unknown).toEqual({ stage: 'review', liaison: '리뷰', owner: 'REVIEW-LOOP', declared: false, ledger: null, doors: 0, paths: [], sidePaths: 0 });
  expect(stageLedgerSummary(r.rows)).toBe('단계 원장 1:1:1 1/2 — 배정 DSP stage-ledger/assign.jsonl 문 1 · 옆문 2 — 미선언: 리뷰');
});

test('side paths per stage: every matching path but the first (the door owner\'s own) · the catch-all is not a path', () => {
  const r = lintStageLedgers({ chain: chain(['assign', '배정'], ['review', '리뷰']), liaison, policies: [
    { file: 'assign.yaml', doc: assignDoc() }, { file: 'review.yaml', doc: reviewDoc() }] });
  expect(r.rows.map(x => [x.stage, x.paths.length, x.sidePaths]) as unknown).toEqual([['assign', 3, 2], ['review', 1, 0]]);
});

test('fail-closed: an unreadable YAML · a stage outside the chain · a broken chain · a chain stage not in the liaison map are errors', () => {
  const r = lintStageLedgers({ chain: chain(['assign', '배정'], ['land', '착지']), liaison, policies: [
    { file: 'assign.yaml', error: 'bad indentation' }, { file: 'x.yaml', doc: { version: 1, stage: 'nope' } }] });
  expect(r.findings.filter(f => f.level === 'error') as unknown).toEqual([
    { level: 'error', code: 'stage-ledger-chain', message: 'chain.yaml: land → 착지 is not a liaison-map rnr stage' },
    { level: 'error', code: 'stage-ledger-policy', message: 'assign.yaml: bad indentation' },
    { level: 'error', code: 'stage-ledger-unknown-stage', message: 'x.yaml: stage "nope" is not in chain.yaml' },
  ]);
  const broken = lintStageLedgers({ chain: { file: 'chain.yaml', doc: { stages: 'no' } }, policies: [], liaison });
  expect(broken.findings as unknown).toEqual([{ level: 'error', code: 'stage-ledger-chain', message: 'chain.yaml: version 1 and a stages list required' }]);
});

test('the REAL repo: stage-ledger YAMLs ⊕ chain.yaml against liaison-map.yaml lint with 0 errors · 3/8 declared', () => {
  const { map, errors } = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8'));
  expect(errors as unknown).toEqual([]);
  const r = lintStageLedgers(readStageLedgerLintInput(liaisonStageFacts(map!.rnr.domains.values())));
  expect(r.findings.filter(f => f.level === 'error') as unknown).toEqual([]);
  expect(r.findings.map(f => f.code) as unknown).toEqual(['stage-ledger-missing', 'stage-ledger-missing', 'stage-ledger-missing', 'stage-ledger-missing', 'stage-ledger-missing']);
  expect(r.rows.map(x => [x.stage, x.owner, x.declared, x.ledger, x.doors, x.sidePaths]) as unknown).toEqual([
    ['supply', 'BRD', false, null, 0, 0],
    ['assign', 'DSP', true, 'stage-ledger/assign.jsonl', 1, 5],
    ['implement', 'RUN-DOCTOR', false, null, 0, 0],
    ['pregate', 'GATE-DESK', false, null, 0, 0],
    ['review', 'REVIEW-LOOP', true, 'stage-ledger/review.jsonl', 1, 3],
    ['judge', 'JUDGE-BUTLER', false, null, 0, 0],
    ['land', 'TRAIN-MANAGER', false, null, 0, 0],
    ['rail', 'RELEASE-ROCKET', true, 'stage-ledger/rail.jsonl', 1, 6],
  ]);
});
