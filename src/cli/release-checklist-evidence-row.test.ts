// CONTRACT-SYNTHETIC-ROW-RUN — `release checklist evidence run <칸> --row <id>` runs a contract's synthetic row command, and the
// line it appends is the one the judge's settlement reads for that row (contract-evidence eventPassed). Before: the run door only
// executed the title/doneProof command, so a `kind: synthetic` `bun test …` row (0.4.18: 78 yellow cells · 18 refused «missing C3
// synthetic bun test …» e.g. ATELIER-ENGINE-RUNPOD-NATIVE) could never settle.
// Literals: the contract rows copy docs/goals/ATELIER-ENGINE-RUNPOD-NATIVE.contract.yaml (C1 sim · C3 synthetic) as of 12-17.
import { expect, test } from 'bun:test';
import { runChecklistEvidence, type ChecklistEvidenceRunDeps } from './release-checklist-read-cli.js';
import { contractEvidence } from '../kit/requirement-judge/contract-evidence.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import type { GoalContract } from '../kit/goal-contract/index.js';

const C3_COMMAND = 'bun test src/kit/atelier-gen3d';
const TITLE_COMMAND = "eln sim run 'desktop/ATELIER-ENGINE-RUNPOD'";
const contract: GoalContract = {
  contract: 'goal-contract@1',
  goal: 'ROW-RUN-CELL',
  sim: { device: 'desktop', status: 'exists' },
  core: [
    { id: 'C1', claim: 'scene claim', security4: 'none', proof: { kind: 'sim', ref: 'desktop/ATELIER-ENGINE-RUNPOD', status: 'new' } },
    { id: 'C3', claim: 'registry order and no key strings', security4: 'none', proof: { kind: 'synthetic', ref: C3_COMMAND, status: 'new' } },
    { id: 'C4', claim: 'scene as synthetic', security4: 'none', proof: { kind: 'synthetic', ref: "eln sim run 'desktop/ATELIER-ENGINE-RUNPOD-EDGES'", status: 'new' } },
  ],
  edges: [],
} as GoalContract;
const cell = {
  id: 'ROW-RUN-CELL', title: `3D 엔진\n- 완료 경계 실물: ${TITLE_COMMAND} · rc 0`, status: 'yellow',
  updatedAt: '2026-12-17T00:00:00.000Z', updatedBy: 'OP', evidence: 'PR #1 MERGED', contract,
  doneProof: { universe: 'sim', command: TITLE_COMMAND },
} satisfies ChecklistItem;
const RUN_ID = '6a0e2c1b-8d4f-4b7a-9c3e-2f1d0b9a8c7e';
const AT = '2026-12-17T10:00:00.000Z';

function fake(item: ChecklistItem = cell, status = 0) {
  const executed: (readonly string[])[] = [];
  const logged: Record<string, unknown>[] = [];
  const appended: string[] = [];
  let current: ChecklistItem = item;
  const deps: ChecklistEvidenceRunDeps = {
    hqWriteAllowed: () => true,
    readItem: (_v, id) => (id === current.id ? current : undefined),
    localHost: () => 'test-host-a',
    execute: (argv) => { executed.push(argv); return { status }; },
    log: (data) => { logged.push(data); },
    appendEvidence: (_v, _item, line) => { appended.push(line); },
    now: () => new Date(AT),
    runId: () => RUN_ID,
    cwd: process.cwd(),
    registryHosts: () => [],
    headSha: () => null,
    dispatch: () => ({ kind: 'unreachable', reason: 'not used' }),
    logDispatch: () => {},
    remoteEventObserved: () => true,
    localTreeRunsTests: () => true,
  };
  return { deps, executed, logged, appended, swap: (next: ChecklistItem) => { current = next; } };
}

const settledC3 = (evidenceLines: readonly string[]): boolean =>
  contractEvidence(contract, { sim: { need: 'none' }, focusedTests: [], eventReceipts: evidenceLines }).passedProofs.has(`synthetic:${C3_COMMAND}`);

test('--row C3 runs the row command and its E4 line settles C3 in the judge settlement', () => {
  const { deps, executed, logged, appended } = fake();
  const result = runChecklistEvidence('0.4.18', cell.id, deps, { row: 'C3' });
  expect(result.rc).toBe(0);
  expect(result.command).toBe(C3_COMMAND);
  expect(executed).toEqual([['bun', 'test', './src/kit/atelier-gen3d']]);
  expect(logged[0]).toMatchObject({ command: C3_COMMAND, contractRow: 'C3', cellId: cell.id, rc: 0 });
  expect(appended).toEqual([`E4 test 층 — runId ${RUN_ID} · event: checklist.evidence.run · ${AT} · host test-host-a · 칸 ${cell.id} · 명령: ${C3_COMMAND} · rc 0 (evidence run · synthetic/test)`]);
  expect(settledC3(appended)).toBe(true);
});

test('without --row the title command runs and C3 stays unsettled (the gap the row door closes)', () => {
  const { deps, appended } = fake();
  // the doneProof command is a sim scene — not a bun test, so it executes locally through the isolated runner
  runChecklistEvidence('0.4.18', cell.id, deps);
  expect(appended).toHaveLength(1);
  expect(appended[0]).toContain(`증거 명령: ${TITLE_COMMAND} · rc 0`);
  expect(appended[0]).not.toContain(C3_COMMAND);
  expect(settledC3(appended)).toBe(false);
});

test('--row refuses rows it cannot prove: absent row · sim row · scene-shaped synthetic row · no contract — nothing runs', () => {
  for (const [row, words] of [['C9', 'C9 행이 없다'], ['C1', '증명은 sim'], ['C4', '장면 행이다']] as const) {
    const { deps, executed, appended } = fake();
    expect(() => runChecklistEvidence('0.4.18', cell.id, deps, { row })).toThrow(words);
    expect(executed).toEqual([]);
    expect(appended).toEqual([]);
  }
  const { contract: _drop, ...bare } = cell;
  const { deps, executed } = fake(bare);
  expect(() => runChecklistEvidence('0.4.18', cell.id, deps, { row: 'C3' })).toThrow('계약(goal-contract@1)이 없다');
  expect(executed).toEqual([]);
});

test('--row: a contract row rewritten while the run was in flight appends nothing (the receipt binds the command that ran)', () => {
  const f = fake();
  const moved = { ...cell, contract: { ...contract, core: contract.core.map(r => r.id === 'C3' ? { ...r, proof: { ...r.proof, ref: 'bun test src/kit/atelier-gen3d/registry.test.ts' } } : r) } } as ChecklistItem;
  const exec = f.deps.execute;
  f.deps.execute = (argv, cwd) => { f.swap(moved); return exec(argv, cwd); };
  const result = runChecklistEvidence('0.4.18', cell.id, f.deps, { row: 'C3' });
  expect(result.rc).toBe(0);
  expect(result.evidenceLine).toBeNull();
  expect(f.appended).toEqual([]);
});

test('--row: a failing run (rc≠0) logs the receipt but appends no E4 line, and C3 stays unsettled', () => {
  const { deps, logged, appended } = fake(cell, 1);
  const result = runChecklistEvidence('0.4.18', cell.id, deps, { row: 'C3' });
  expect(result.rc).toBe(1);
  expect(result.evidenceLine).toBeNull();
  expect(logged[0]).toMatchObject({ command: C3_COMMAND, contractRow: 'C3', rc: 1 });
  expect(appended).toEqual([]);
  expect(settledC3(appended)).toBe(false);
});

test('--row refuses a row id outside [A-Za-z0-9_-] before reading or running anything', () => {
  for (const row of ['C3;id', 'C3 C1', '$(id)', '../C3', '']) {
    const { deps, executed, appended } = fake();
    expect(() => runChecklistEvidence('0.4.18', cell.id, deps, { row })).toThrow('행 id 는 영숫자');
    expect(executed).toEqual([]);
    expect(appended).toEqual([]);
  }
});

test('--row fails closed when the row carries a command different from its ref (the settlement key is the ref)', () => {
  const split = { ...cell, contract: { ...contract, core: contract.core.map(r => r.id === 'C3' ? { ...r, proof: { ...r.proof, command: 'bun test src/kit/atelier-gen3d/registry.test.ts' } } : r) } } as ChecklistItem;
  const { deps, executed, appended } = fake(split);
  expect(() => runChecklistEvidence('0.4.18', cell.id, deps, { row: 'C3' })).toThrow('ref(bun test src/kit/atelier-gen3d) 와 다르다');
  expect(executed).toEqual([]);
  expect(appended).toEqual([]);
  // a command equal to the ref is the same row — it runs the ref
  const same = { ...cell, contract: { ...contract, core: contract.core.map(r => r.id === 'C3' ? { ...r, proof: { ...r.proof, command: C3_COMMAND } } : r) } } as ChecklistItem;
  const ok = fake(same);
  expect(runChecklistEvidence('0.4.18', cell.id, ok.deps, { row: 'C3' }).command).toBe(C3_COMMAND);
  expect(ok.executed).toEqual([['bun', 'test', './src/kit/atelier-gen3d']]);
});
